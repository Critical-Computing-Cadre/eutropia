import { randomUUID } from "node:crypto";
import {
  clientMessageSchema,
  dirOf,
  type FlowView,
  interfaceTexts,
  languageOf,
  MAX_MESSAGE_LENGTH,
  SILENT_AFTER_MS,
  textsFor,
} from "@eutropia/core";
import {
  addReport,
  connections,
  type Database,
  participants,
  recordEvent,
  seats,
} from "@eutropia/db";
import { resolveFeatures, type SeatFeatures } from "@eutropia/features";
import { and, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import type { WSContext, WSEvents } from "hono/ws";
import { leaveStudy, noteAway, noteBack, reconcileAway } from "./dropouts.ts";
import { findSession } from "./enter.ts";
import { endChatOnReport, enterFlow, noteOpened, Over, Refused } from "./flow/advance.ts";
import { submitCheck } from "./flow/checks.ts";
import { personAnswers, personContinue, personDecline, studyOfLaunch } from "./flow/person.ts";
import { finishRound, saveStroke, strokesOf } from "./flow/rounds.ts";
import { personView } from "./flow/view.ts";
import { closeArticle, forwardMessage, noteForwardSheet, openArticle } from "./forwards.ts";
import { announce, type Connection, type Hub, type LiveNews, tell } from "./hub.ts";
import { matchFor } from "./lobby.ts";
import { newestSuggestions } from "./mediators/suggestions.ts";
import { acceptMessage, Closed } from "./messages/accept.ts";
import { noteImage } from "./messages/image.ts";
import { readSince } from "./messages/read.ts";
import { placeOf } from "./place.ts";
import { fresh, STALE_AFTER_MS } from "./presence.ts";
import { react, reactedFor, reactionsOf } from "./reactions.ts";
import { describeError } from "./report.ts";
import { NotAllowed } from "./round-message.ts";
import { noteTap, openChat, quickReply } from "./scripts.ts";
import { NotAnswerable } from "./windows.ts";
import { withdrawFrom } from "./withdraw.ts";

/**
 * What someone with no seat is shown of other people: nothing, since there's nobody yet. The
 * timer and labels are the study's own setting, and mean nothing until there's a chat.
 */
const NOTHING_TO_SEE = { typingIndicator: false, onlineStatus: false };
const NO_FEATURES: SeatFeatures = {
  ...NOTHING_TO_SEE,
  timer: false,
  messageLabels: false,
  suggestions: false,
  readMarks: false,
  reactions: false,
  replies: false,
  forward: false,
};

export interface SocketDeps {
  db: Database;
  hub: Hub;
  /** Names this copy of the server in `connections`. */
  copyId: string;
  silentAfterMs?: number;
  /** Releases anything due now. */
  release(): Promise<void>;
  /** Makes sure a release happens when this comes due. */
  releaseAt(due: Date): void;
  isClosed(): boolean;
  /** Where a completion code is handed to the recruiter. Prolific's, unless a test says. */
  completeUrl?: string | undefined;
}

export interface Sockets {
  /** The handlers for one new connection. */
  handlers(): WSEvents;
  /** Sends a connection everything numbered it hasn't had yet. */
  pump(connection: Connection): void;
  /** Sends a connection its seat's place in the flow, if it has changed. */
  pushFlow(connection: Connection): void;
  /** Passes on news from another copy (or this one) about who's online or typing. */
  onLiveNews(news: LiveNews): void;
  /** Looks again for someone with no seat: their place, or a seat they've been given. */
  catchUpPerson(connection: Connection): void;
  /** Keeps this copy's connections counted as online. */
  refresh(): Promise<void>;
  /** Ends every connection on this copy, telling everyone else. */
  dropAll(): Promise<void>;
}

export function createSockets(deps: SocketDeps): Sockets {
  const { db, hub } = deps;
  const silentAfterMs = deps.silentAfterMs ?? SILENT_AFTER_MS;

  function report(what: string, error: unknown): void {
    // The kind of error only. Its message can hold what someone typed.
    if (!deps.isClosed()) console.error(`${what}: ${describeError(error)}`);
  }

  /** A connection's place in the flow, as the person on it should see it. */
  async function viewFor(connection: Connection) {
    const flow = await personView(db, connection.participantId, {
      completeUrl: deps.completeUrl,
    });
    if (flow.view.kind === "end") connection.over = true;
    return flow;
  }

  function pump(connection: Connection): void {
    const { seatId } = connection;
    // Nothing is numbered for someone who has no seat.
    if (!connection.ready || !seatId) return;
    connection.sending = connection.sending
      .then(async () => {
        for (;;) {
          const items = await readSince(db, seatId, connection.sentSeq);
          for (const item of items) {
            tell(connection.socket, { type: "item", ...item });
            connection.sentSeq = item.seq;
          }
          // A full batch means there may be more.
          if (items.length < 200) return;
        }
      })
      .catch((error) => report("Sending items failed", error));
  }

  /**
   * Sends a seat that draws what it has drawn in the round it's in, once a round on each
   * connection. Only the seat that drew it is ever sent a drawing: a seat whose view can't draw,
   * such as the giver's, is sent nothing.
   */
  async function sendStrokes(connection: Connection, view: FlowView): Promise<void> {
    const { seatId } = connection;
    if (!seatId || view.kind !== "activity" || !view.task?.canDraw) return;
    if (connection.strokesSent === view.key) return;
    const items = await strokesOf(db, seatId, view.key);
    tell(connection.socket, { type: "strokes", stage: view.key, items });
    connection.strokesSent = view.key;
  }

  /**
   * Keeps what a connection is sent in step with the view it's shown: a round's features in a
   * round, and the seat's own anywhere else. Typing, online status and suggestions are checked
   * against these. Someone with no seat keeps what they were given at hello.
   */
  async function useFeaturesOf(connection: Connection, view: FlowView): Promise<void> {
    if (!connection.seatId) return;
    connection.features =
      view.kind === "activity" ? view.features : (await placeOf(db, connection.seatId)).features;
  }

  function pushFlow(connection: Connection): void {
    if (!connection.ready) return;
    // On the same queue as items, so a message never arrives after the stage change it led to.
    connection.sending = connection.sending
      .then(async () => {
        const flow = await viewFor(connection);
        if (flow.version <= connection.sentFlow) return;
        await useFeaturesOf(connection, flow.view);
        tell(connection.socket, { type: "flow", ...flow });
        connection.sentFlow = flow.version;
        await sendStrokes(connection, flow.view);
        // Nobody is typing in a chat they've left, whatever their app last said. Without this
        // the log would show someone typing long after the chat ended under them.
        if (flow.view.kind !== "activity") {
          for (const channel of [...connection.typing]) await setTyping(connection, channel, false);
        }
      })
      .catch((error) => report("Sending a place in the flow failed", error));
  }

  function onLiveNews(news: LiveNews): void {
    if (news.kind === "flow") {
      for (const connection of hub.ofSeat(news.seatId)) pushFlow(connection);
      return;
    }
    if (news.kind === "suggestions") {
      for (const connection of hub.ofSeat(news.seatId)) offerSuggestions(connection);
      return;
    }
    if (news.kind === "reactions") {
      const ready = [...hub.ofWorld(news.worldId)].filter((connection) => connection.ready);
      if (ready.length === 0) return;
      void reactionsOf(db, [news.messageId])
        .then((reacted) => {
          const by = reacted.get(news.messageId) ?? [];
          for (const connection of ready) {
            tell(connection.socket, { type: "reactions", messageId: news.messageId, by });
          }
        })
        .catch((error) => report("Telling reactions failed", error));
      return;
    }
    if (news.kind === "person") {
      for (const connection of hub.ofParticipant(news.participantId)) catchUpPerson(connection);
      return;
    }
    for (const connection of hub.ofWorld(news.worldId)) {
      if (connection.seat === news.seat || !connection.ready) continue;
      if (news.kind === "presence") {
        if (!connection.features.onlineStatus) continue;
        if (connection.online.get(news.seat) === news.online) continue;
        connection.online.set(news.seat, news.online);
        tell(connection.socket, { type: "presence", seat: news.seat, online: news.online });
      } else if (connection.features.typingIndicator) {
        tell(connection.socket, {
          type: "typing",
          seat: news.seat,
          channel: news.channel,
          on: news.on,
        });
      }
    }
  }

  async function setTyping(connection: Connection, channel: string, on: boolean): Promise<void> {
    const channelId = connection.channels.get(channel);
    const { seatId, worldId, seat } = connection;
    if (!channelId || !seatId || !worldId || !seat) return;
    if (connection.typing.has(channel) === on) return;
    if (on) {
      // Typing only means something in a chat that's open to this seat, on this channel.
      const { view } = await viewFor(connection);
      if (view.kind !== "activity" || view.channel !== channel) return;
    }
    if (on) connection.typing.add(channel);
    else connection.typing.delete(channel);
    await recordEvent(db, {
      type: on ? "typing.started" : "typing.stopped",
      worldId,
      seatId,
      payload: { channelId },
    });
    await announce(db, {
      kind: "typing",
      worldId,
      seat,
      channel,
      on,
    });
  }

  /** Ends a connection that had said hello: forgets it, records it, and tells the others. */
  async function leave(connection: Connection, reason: "closed" | "silent"): Promise<void> {
    // A server shutting down ends each connection itself, and then the socket closing ends it
    // again. Once is enough.
    if (connection.left) return;
    connection.left = true;
    hub.remove(connection);
    try {
      for (const channel of [...connection.typing]) await setTyping(connection, channel, false);
      await db.delete(connections).where(eq(connections.id, connection.id));
      const { seatId, worldId, seat } = connection;
      await recordEvent(db, {
        type: "seat.disconnected",
        worldId,
        seatId,
        participantId: connection.participantId,
        payload: { sessionId: connection.sessionId, reason },
      });
      // If that was their last connection, they're away from now.
      await noteAway(db, connection.participantId);
      if (seatId && worldId && seat) {
        // Another window, or another copy, may still hold this seat.
        const still = await db.$count(connections, and(eq(connections.seatId, seatId), fresh()));
        await announce(db, { kind: "presence", worldId, seat, online: still > 0 });
      }
    } catch (error) {
      report("Recording a departure failed", error);
    }
  }

  /** Sends a connection its seat's newest suggested replies, after anything already queued. */
  function offerSuggestions(connection: Connection): void {
    const { seatId } = connection;
    if (!connection.ready || !seatId || !connection.features.suggestions) return;
    connection.sending = connection.sending
      .then(async () => {
        const newest = await newestSuggestions(db, seatId);
        if (newest) tell(connection.socket, { type: "suggestions", ...newest });
      })
      .catch((error) => report("Offering suggestions failed", error));
  }

  /** Matches the lobby someone has just reached, without making them wait to be told so. */
  function tryMatch(participantId: string): void {
    matchFor(db, participantId).catch((error) => report("Matching a lobby failed", error));
  }

  /**
   * Gives a connection the seat its person holds: what the seat can see, its channels, and its
   * place among the connections of its seat and world. Done at hello for someone already
   * matched, and at the moment of matching for someone who was waiting.
   */
  async function takeSeat(connection: Connection, seatId: string): Promise<void> {
    const place = await placeOf(db, seatId);
    // The first time anyone opens a seat is when it starts its flow. A seat someone was matched
    // into has been put on its stage already.
    await enterFlow(db, seatId);
    connection.seatId = seatId;
    connection.worldId = place.worldId;
    connection.seat = place.key;
    connection.features = place.features;
    connection.channels = place.channels;
    // The seat's place in the flow is counted on its own, from the start.
    connection.sentFlow = 0;
    await db.update(connections).set({ seatId }).where(eq(connections.id, connection.id));
    hub.add(connection);
  }

  /**
   * Something has changed for this connection's person. If they've been given a seat since the
   * connection last looked, it takes the seat and is told everything again. Either way it's
   * sent their place, if that has changed.
   */
  function catchUpPerson(connection: Connection): void {
    if (!connection.ready) return;
    connection.sending = connection.sending
      .then(async () => {
        if (connection.seatId || connection.left) return;
        const [person] = await db
          .select({ seatId: participants.seatId })
          .from(participants)
          .where(eq(participants.id, connection.participantId));
        if (!person?.seatId) return;
        await takeSeat(connection, person.seatId);
        await greet(connection);
      })
      .catch((error) => report("Giving a connection its seat failed", error))
      .then(() => pushFlow(connection));
  }

  async function hello(
    socket: WSContext,
    session: string,
    after: number,
  ): Promise<Connection | null> {
    const found = await findSession(db, session);
    if (!found) return null;
    // Someone with no seat is shown what the study shows everyone, before any seat's own settings.
    const study = found.launchId ? await studyOfLaunch(db, found.launchId) : null;
    const [anySeat] = study?.seats ?? [];

    const connection: Connection = {
      socket,
      id: randomUUID(),
      sessionId: found.sessionId,
      participantId: found.participantId,
      seatId: null,
      worldId: null,
      seat: null,
      features:
        study && anySeat
          ? { ...resolveFeatures(study, anySeat.key), ...NOTHING_TO_SEE }
          : NO_FEATURES,
      channels: new Map(),
      sentSeq: after,
      sentFlow: 0,
      sending: Promise.resolve(),
      ready: false,
      online: new Map(),
      typing: new Set(),
      left: false,
      over: false,
      strokesSent: null,
    };

    await db.insert(connections).values({
      id: connection.id,
      participantId: found.participantId,
      seatId: null,
      sessionId: found.sessionId,
      copyId: deps.copyId,
    });
    // Known to the hub before anything is read, so news that arrives meanwhile isn't lost.
    hub.add(connection);
    try {
      // Whatever they were, they're here now.
      await noteBack(db, found.participantId);
      if (found.seatId) await takeSeat(connection, found.seatId);
      await greet(connection);
    } catch (error) {
      // Leave nothing behind that would keep this person looking online.
      hub.remove(connection);
      await db.delete(connections).where(eq(connections.id, connection.id));
      throw error;
    }
    // In case they were matched while this connection wasn't yet ready to be told.
    catchUpPerson(connection);
    // Someone waiting in a lobby can be matched now that their page is open.
    if (!connection.seatId) tryMatch(connection.participantId);
    return connection;
  }

  /**
   * Records the arrival, tells the app it may start, and tells the others. Run at hello, and
   * again when a connection gains its seat, so the app is told everything about the seat at once.
   */
  async function greet(connection: Connection): Promise<void> {
    const { socket, seatId, worldId, seat } = connection;
    await recordEvent(db, {
      type: "seat.connected",
      worldId,
      seatId,
      participantId: connection.participantId,
      payload: { sessionId: connection.sessionId },
    });

    // First, so what the seat is shown of the others follows the stage it's on.
    const flow = await viewFor(connection);
    await useFeaturesOf(connection, flow.view);

    let rest: { seat: string; name: string | null; online: boolean | null; agent: boolean }[] = [];
    let seq = 0;
    if (seatId && worldId) {
      const others = await db
        .select({ id: seats.id, key: seats.key, lastSeq: seats.lastSeq })
        .from(seats)
        .where(eq(seats.worldId, worldId));
      const here = await db
        .selectDistinct({ seatId: connections.seatId })
        .from(connections)
        .where(
          and(
            inArray(
              connections.seatId,
              others.map((other) => other.id),
            ),
            ne(connections.seatId, seatId),
            fresh(),
          ),
        );
      const online = new Set(here.map((row) => row.seatId));
      // An AI is always there, and so is a scripted member. Whether a person is told it's an
      // AI is the study's to say. A scripted member is never shown as anything but a person.
      const ais = await db
        .select({ seatId: participants.seatId, scripted: participants.scripted })
        .from(participants)
        .where(
          and(
            inArray(
              participants.seatId,
              others.map((other) => other.id),
            ),
            or(isNotNull(participants.agent), eq(participants.scripted, true)),
          ),
        );
      const alwaysHere = new Set(ais.map((row) => row.seatId));
      const aiSeats = new Set(ais.filter((row) => !row.scripted).map((row) => row.seatId));
      seq = others.find((other) => other.id === seatId)?.lastSeq ?? 0;
      const place = await placeOf(db, seatId);
      const shown = connection.features.onlineStatus;
      rest = others
        .filter((other) => other.id !== seatId)
        .map((other) => ({
          seat: other.key,
          name: place.seats.find((known) => known.id === other.id)?.name ?? null,
          online: shown ? online.has(other.id) || alwaysHere.has(other.id) : null,
          agent: aiSeats.has(other.id) && place.study.tellings.partnerIsAgent === "shown",
        }));
      for (const other of rest) {
        if (other.online !== null) connection.online.set(other.seat, other.online);
      }
    }

    // The seat's language is its cell's. Someone without a seat has no cell yet, so it's the
    // study's own.
    const place = seatId ? await placeOf(db, seatId) : null;
    let study = place?.study;
    if (!study) {
      const [person] = await db
        .select({ launchId: participants.launchId })
        .from(participants)
        .where(eq(participants.id, connection.participantId));
      if (person?.launchId) study = await studyOfLaunch(db, person.launchId);
    }
    const language = study ? languageOf(study, place?.cell ?? null) : "en";
    // For the export: the language this person was last shown the app in.
    await db
      .update(participants)
      .set({ language })
      .where(
        and(
          eq(participants.id, connection.participantId),
          sql`${participants.language} is distinct from ${language}`,
        ),
      );
    tell(socket, {
      type: "ready",
      seat,
      seq,
      // The server's clock, so an app never has to trust its own.
      now: new Date().toISOString(),
      // The seat's own, which the app uses on every page but a round. A round's own come in its
      // view, and this connection is held to them while it's there.
      features: seatId ? (await placeOf(db, seatId)).features : connection.features,
      others: rest,
      // Whether a report from a chat ends it for the pair, as the study says. Someone with no
      // seat has no chat, and is greeted again once they have one.
      reportEndsChat: study?.reports !== undefined,
      // The app's own words in the seat's language, with the study's own in place of defaults.
      texts: study ? textsFor(study, language) : { ...interfaceTexts },
      language,
      dir: dirOf(language),
      flow,
    });
    connection.sentFlow = flow.version;
    // An app takes `ready` as everything it knows, so its drawing comes again after it.
    connection.strokesSent = null;
    await sendStrokes(connection, flow.view);
    connection.ready = true;
    pump(connection);
    // The reactions on what it has, after the items they're on.
    const reactedSeat = connection.seatId;
    if (reactedSeat) {
      connection.sending = connection.sending
        .then(async () => {
          const reacted = await reactionsOf(db, await reactedFor(db, reactedSeat));
          for (const [messageId, by] of reacted) {
            tell(connection.socket, { type: "reactions", messageId, by });
          }
        })
        .catch((error) => report("Sending reactions failed", error));
    }
    // In case it changed while this connection wasn't yet ready to be told.
    pushFlow(connection);
    if (worldId && seat) await announce(db, { kind: "presence", worldId, seat, online: true });
    // The newest suggestions, if this seat has any, in case they came while it was away.
    offerSuggestions(connection);
  }

  /**
   * Clears out connections a dead copy left behind, and tells everyone those seats are gone.
   * A copy that stops normally says so itself. One that crashes can't.
   */
  async function sweepStale(): Promise<void> {
    const stale = await db.execute<{
      participant_id: string;
      seat_id: string | null;
      world_id: string | null;
      key: string | null;
    }>(sql`
      with gone as (
        delete from connections
        where seen_at <= clock_timestamp() - ${`${STALE_AFTER_MS} milliseconds`}::interval
        returning seat_id, participant_id
      )
      select distinct gone.participant_id, s.id as seat_id, s.world_id, s.key
      from gone left join seats s on s.id = gone.seat_id`);
    for (const row of stale) {
      // The copy that held them can't say they've gone, so whoever notices says it.
      await noteAway(db, row.participant_id);
      if (!row.seat_id || !row.world_id || !row.key) continue;
      const still = await db.$count(connections, and(eq(connections.seatId, row.seat_id), fresh()));
      if (still === 0) {
        await announce(db, {
          kind: "presence",
          worldId: row.world_id,
          seat: row.key,
          online: false,
        });
      }
    }
  }

  function handlers(): WSEvents {
    let connection: Connection | null = null;
    let ended = false;
    let silence: NodeJS.Timeout | undefined;
    // Everything from one connection is handled one after another, in the order it arrived.
    // Otherwise a burst of messages could be recorded, and so delivered, out of order.
    let work: Promise<void> = Promise.resolve();

    function end(socket: WSContext, reason: "closed" | "silent"): void {
      if (ended) return;
      ended = true;
      clearTimeout(silence);
      const leaving = connection;
      if (leaving) work = work.then(() => leave(leaving, reason));
      socket.close();
    }

    function listenForSilence(socket: WSContext): void {
      clearTimeout(silence);
      silence = setTimeout(() => end(socket, "silent"), silentAfterMs);
    }

    async function handle(raw: string, socket: WSContext): Promise<void> {
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        json = null;
      }
      const parsed = clientMessageSchema.safeParse(json);

      if (!connection) {
        // Nothing is allowed before a valid hello, so a stranger learns nothing.
        if (parsed.success && parsed.data.type === "hello") {
          connection = await hello(socket, parsed.data.session, parsed.data.after);
          // The socket may have closed while hello was at work, with nothing yet to clean up.
          if (connection && ended) await leave(connection, "closed");
        }
        if (!connection) {
          tell(socket, { type: "error", code: "no-session" });
          end(socket, "closed");
        }
        return;
      }

      if (!parsed.success) {
        // If it was meant as a message, say which one, so the app doesn't wait for it forever.
        const meant =
          typeof json === "object" && json !== null ? (json as Record<string, unknown>) : {};
        const clientId =
          meant.type === "send" && typeof meant.clientId === "string"
            ? meant.clientId.slice(0, 200)
            : null;
        const tooLong = typeof meant.text === "string" && meant.text.length > MAX_MESSAGE_LENGTH;
        if (tooLong) {
          tell(socket, { type: "error", code: "too-long", ...(clientId ? { clientId } : {}) });
        } else if (clientId) {
          tell(socket, { type: "error", code: "not-sent", clientId });
        } else {
          tell(socket, { type: "error", code: "bad-message" });
        }
        return;
      }

      const message = parsed.data;
      switch (message.type) {
        case "ping":
          tell(socket, { type: "pong" });
          return;
        case "hello":
          tell(socket, { type: "error", code: "bad-message" });
          return;
        case "typing":
          await setTyping(connection, message.channel, message.on);
          return;
        case "leave":
          try {
            // Leaving twice, or after the end, is nothing to tell anyone.
            await leaveStudy(db, connection.participantId);
          } catch (error) {
            report("Leaving the study failed", error);
            tell(socket, { type: "error", code: "failed" });
          }
          return;
        case "report":
          try {
            // Allowed even after the end: that's when some problems are noticed.
            const kept = await addReport(db, connection.participantId, message.text);
            if (!kept) {
              tell(socket, { type: "error", code: "failed" });
              return;
            }
            tell(socket, { type: "reported", clientId: message.clientId });
          } catch (error) {
            report("Keeping a report failed", error);
            tell(socket, { type: "error", code: "failed" });
            return;
          }
          try {
            // The report is kept whatever happens here, and its sender has been told so.
            await endChatOnReport(db, connection.participantId);
          } catch (error) {
            report("Ending a chat on a report failed", error);
          }
          return;
        case "continue":
        case "decline":
        case "withdraw":
        case "opened":
        case "answers":
          try {
            const who = connection.participantId;
            if (message.type === "continue") {
              await personContinue(db, who, message.stage);
              if (!connection.seatId) tryMatch(who);
            } else if (message.type === "decline") {
              await personDecline(db, who, message.stage);
            } else if (message.type === "withdraw") {
              // Only a seat is ever on a withdraw page: it comes after the last activity.
              if (!connection.seatId) throw new Refused("There's nothing to withdraw from here.");
              await withdrawFrom(db, connection.seatId, message.stage, who);
            } else if (message.type === "opened") {
              // Only a seat is ever sent out to a link.
              if (!connection.seatId) return;
              await noteOpened(db, connection.seatId, message.stage);
            } else {
              const result = await personAnswers(db, who, message.stage, message.values);
              if (result.ok && !connection.seatId) tryMatch(who);
              if (!result.ok) {
                tell(socket, { type: "error", code: "bad-answers", questions: result.questions });
              }
            }
          } catch (error) {
            // The person pressed a button. If it did nothing, they have to be told. Being
            // refused isn't a fault of the server's, so only the rest is reported.
            // Someone whose part is over already has their last page, and is told nothing.
            if (error instanceof Over) return;
            if (!(error instanceof Refused)) report("Changing a seat's place failed", error);
            tell(socket, { type: "error", code: "failed" });
          }
          return;
        case "open-chat":
          try {
            // Only a seat is ever on a round.
            if (connection.seatId) {
              await openChat(db, connection.seatId, message.stage, connection.participantId);
            }
          } catch (error) {
            if (error instanceof Over) return;
            report("Opening a chat failed", error);
            tell(socket, { type: "error", code: "failed" });
          }
          return;
        case "quick": {
          // Refused as a message would be: the app shows nothing came of it.
          if (connection.over || !connection.seatId) {
            tell(socket, { type: "error", code: "not-sent" });
            return;
          }
          let accepted: Awaited<ReturnType<typeof quickReply>>;
          try {
            accepted = await quickReply(db, connection.seatId, message.stage, message.key);
          } catch (error) {
            if (!(error instanceof NotAnswerable || error instanceof Closed)) {
              report("Taking a quick reply failed", error);
            }
            tell(socket, { type: "error", code: "not-sent" });
            return;
          }
          void deps.release();
          for (const due of accepted.dueAt) deps.releaseAt(due);
          return;
        }
        case "chat-tapped":
        case "call":
          try {
            // Only a seat is ever on a round.
            if (connection.seatId) {
              await noteTap(
                db,
                connection.seatId,
                message.type === "call"
                  ? { stage: message.stage, video: message.video }
                  : { stage: message.stage, chat: message.chat },
              );
            }
          } catch (error) {
            report("Recording a tap failed", error);
          }
          return;
        case "image":
          try {
            // Only a seat is ever shown a message.
            if (connection.seatId) {
              await noteImage(db, connection.seatId, message.messageId, message.open);
            }
          } catch (error) {
            report("Recording an image opened failed", error);
          }
          return;
        case "finish":
          try {
            if (!connection.seatId) throw new Refused("Only a seat is ever in a round.");
            await finishRound(db, connection.seatId, message.stage, connection.participantId);
          } catch (error) {
            if (error instanceof Over) return;
            if (!(error instanceof Refused)) report("Finishing a round failed", error);
            tell(socket, { type: "error", code: "failed" });
          }
          return;
        case "check":
          try {
            // A check always comes after the lobby, so someone with no seat isn't on one.
            if (!connection.seatId) return;
            const result = await submitCheck(
              db,
              connection.seatId,
              message.stage,
              message.option,
              message.try,
              connection.participantId,
            );
            if (!result.ok) tell(socket, { type: "error", code: "bad-answers" });
          } catch (error) {
            if (error instanceof Over) return;
            if (!(error instanceof Refused)) report("Trying a check failed", error);
            tell(socket, { type: "error", code: "failed" });
          }
          return;
        case "stroke":
          try {
            if (!connection.seatId) throw new Refused("Only a seat is ever in a round.");
            await saveStroke(
              db,
              connection.seatId,
              message.stage,
              message.clientId,
              message.stroke,
              connection.participantId,
            );
            tell(socket, { type: "saved", clientId: message.clientId });
          } catch (error) {
            if (!(error instanceof Refused)) report("Keeping a stroke failed", error);
            tell(socket, { type: "error", code: "failed", clientId: message.clientId });
          }
          return;
        case "forward-opened":
        case "forward-cancelled":
        case "forward":
        case "article-opened":
        case "article-closed": {
          if (!connection.seatId || connection.over) {
            tell(socket, { type: "error", code: "closed" });
            return;
          }
          const { seatId } = connection;
          try {
            if (message.type === "forward") {
              await forwardMessage(db, seatId, message);
              tell(socket, { type: "forwarded", messageId: message.messageId });
            } else if (message.type === "article-opened") {
              await openArticle(db, seatId, message);
            } else if (message.type === "article-closed") {
              await closeArticle(db, seatId, message);
            } else {
              await noteForwardSheet(db, seatId, {
                ...message,
                open: message.type === "forward-opened",
              });
            }
          } catch (error) {
            if (error instanceof Closed) tell(socket, { type: "error", code: "closed" });
            else if (error instanceof NotAllowed) tell(socket, { type: "error", code: "not-sent" });
            else {
              report("Recording a forward or an article failed", error);
              tell(socket, { type: "error", code: "failed" });
            }
          }
          return;
        }
        case "react": {
          if (!connection.seatId || connection.over) {
            tell(socket, { type: "error", code: "closed" });
            return;
          }
          try {
            await react(db, connection.seatId, message);
          } catch (error) {
            if (error instanceof Closed) tell(socket, { type: "error", code: "closed" });
            else if (error instanceof NotAllowed) tell(socket, { type: "error", code: "not-sent" });
            else {
              report("Keeping a reaction failed", error);
              tell(socket, { type: "error", code: "failed" });
            }
          }
          return;
        }
        case "send": {
          const refused = { type: "error", code: "not-sent", clientId: message.clientId } as const;
          const { seatId } = connection;
          if (connection.over) {
            // Their part in the study is over, wherever they were.
            tell(socket, { type: "error", code: "closed", clientId: message.clientId });
            return;
          }
          if (!seatId || !connection.channels.has(message.channel)) {
            tell(socket, refused);
            return;
          }
          let accepted: Awaited<ReturnType<typeof acceptMessage>>;
          try {
            accepted = await acceptMessage(db, {
              seatId,
              channelKey: message.channel,
              clientId: message.clientId,
              text: message.text,
              suggestion: message.suggestion,
              stage: message.stage,
              replyTo: message.replyTo,
            });
          } catch (error) {
            if (error instanceof Closed) {
              tell(socket, { type: "error", code: "closed", clientId: message.clientId });
              return;
            }
            // Whatever went wrong, the sender is told, so their app can show it wasn't sent.
            report("Accepting a message failed", error);
            tell(socket, refused);
            return;
          }
          tell(socket, {
            type: "accepted",
            clientId: message.clientId,
            messageId: accepted.messageId,
          });
          // The sender's own copy is due now. The rest get a timer each.
          void deps.release();
          for (const due of accepted.dueAt) deps.releaseAt(due);
          return;
        }
      }
    }

    return {
      onOpen(_event, socket) {
        listenForSilence(socket);
      },
      onMessage(event, socket) {
        if (ended) return;
        listenForSilence(socket);
        const raw = String(event.data);
        work = work
          .then(() => (ended ? undefined : handle(raw, socket)))
          .catch((error) => report("Handling a message failed", error));
      },
      onClose(_event, socket) {
        end(socket, "closed");
      },
    };
  }

  return {
    handlers,
    catchUpPerson,
    pump,
    pushFlow,
    onLiveNews,
    async refresh() {
      await db
        .update(connections)
        .set({ seenAt: sql`clock_timestamp()` })
        .where(eq(connections.copyId, deps.copyId));
      await sweepStale();
      await reconcileAway(db);
    },
    async dropAll() {
      await Promise.all(hub.all().map((connection) => leave(connection, "closed")));
    },
  };
}
