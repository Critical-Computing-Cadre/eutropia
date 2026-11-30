import { randomUUID } from "node:crypto";
import {
  clientMessageSchema,
  MAX_MESSAGE_LENGTH,
  PING_EVERY_MS,
  SILENT_AFTER_MS,
} from "@eutropia/core";
import { type Database, recordEvent, seatConnections, seats } from "@eutropia/db";
import { and, eq, gt, inArray, ne, sql } from "drizzle-orm";
import type { WSContext, WSEvents } from "hono/ws";
import { findSession } from "./enter.ts";
import {
  continueFrom,
  decline,
  enterFlow,
  noteOpened,
  Over,
  Refused,
  submitAnswers,
} from "./flow/advance.ts";
import { flowView } from "./flow/view.ts";
import { announce, type Connection, type Hub, type LiveNews, tell } from "./hub.ts";
import { acceptMessage, Closed } from "./messages/accept.ts";
import { readSince } from "./messages/read.ts";
import { placeOf } from "./place.ts";
import { describeError } from "./report.ts";

/** A connection row not refreshed for this long belongs to a copy that has died. */
const STALE_AFTER_MS = 3 * PING_EVERY_MS;

export interface SocketDeps {
  db: Database;
  hub: Hub;
  /** Names this copy of the server in `seat_connections`. */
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
  /** Keeps this copy's connections counted as online. */
  refresh(): Promise<void>;
  /** Ends every connection on this copy, telling everyone else. */
  dropAll(): Promise<void>;
}

function fresh() {
  return gt(
    seatConnections.seenAt,
    sql`clock_timestamp() - ${`${STALE_AFTER_MS} milliseconds`}::interval`,
  );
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
    const flow = await flowView(db, connection.seatId, {
      participantId: connection.participantId,
      completeUrl: deps.completeUrl,
    });
    if (flow.view.kind === "end") connection.over = true;
    return flow;
  }

  function pump(connection: Connection): void {
    if (!connection.ready) return;
    connection.sending = connection.sending
      .then(async () => {
        for (;;) {
          const items = await readSince(db, connection.seatId, connection.sentSeq);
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

  function pushFlow(connection: Connection): void {
    if (!connection.ready) return;
    // On the same queue as items, so a message never arrives after the stage change it led to.
    connection.sending = connection.sending
      .then(async () => {
        const flow = await viewFor(connection);
        if (flow.version <= connection.sentFlow) return;
        tell(connection.socket, { type: "flow", ...flow });
        connection.sentFlow = flow.version;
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
    if (!channelId || connection.typing.has(channel) === on) return;
    if (on) {
      // Typing only means something in a chat that's open to this seat, on this channel.
      const { view } = await viewFor(connection);
      if (view.kind !== "activity" || view.channel !== channel) return;
    }
    if (on) connection.typing.add(channel);
    else connection.typing.delete(channel);
    await recordEvent(db, {
      type: on ? "typing.started" : "typing.stopped",
      worldId: connection.worldId,
      seatId: connection.seatId,
      payload: { channelId },
    });
    await announce(db, {
      kind: "typing",
      worldId: connection.worldId,
      seat: connection.seat,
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
      await db.delete(seatConnections).where(eq(seatConnections.id, connection.id));
      await recordEvent(db, {
        type: "seat.disconnected",
        worldId: connection.worldId,
        seatId: connection.seatId,
        payload: { sessionId: connection.sessionId, reason },
      });
      // Another window, or another copy, may still hold this seat.
      const still = await db.$count(
        seatConnections,
        and(eq(seatConnections.seatId, connection.seatId), fresh()),
      );
      await announce(db, {
        kind: "presence",
        worldId: connection.worldId,
        seat: connection.seat,
        online: still > 0,
      });
    } catch (error) {
      report("Recording a departure failed", error);
    }
  }

  async function hello(
    socket: WSContext,
    session: string,
    after: number,
  ): Promise<Connection | null> {
    const found = await findSession(db, session);
    if (!found) return null;

    const place = await placeOf(db, found.seatId);
    // The first time anyone opens a seat is when it starts its flow.
    await enterFlow(db, found.seatId);
    const connection: Connection = {
      socket,
      id: randomUUID(),
      sessionId: found.sessionId,
      participantId: found.participantId,
      seatId: found.seatId,
      worldId: found.worldId,
      seat: found.key,
      features: place.features,
      channels: place.channels,
      sentSeq: after,
      sentFlow: 0,
      sending: Promise.resolve(),
      ready: false,
      online: new Map(),
      typing: new Set(),
      left: false,
      over: false,
    };

    await db.insert(seatConnections).values({
      id: connection.id,
      seatId: found.seatId,
      sessionId: found.sessionId,
      copyId: deps.copyId,
    });
    // Known to the hub before the world is read, so news that arrives meanwhile isn't lost.
    hub.add(connection);
    try {
      await greet(connection);
    } catch (error) {
      // Leave nothing behind that would keep this seat looking online.
      hub.remove(connection);
      await db.delete(seatConnections).where(eq(seatConnections.id, connection.id));
      throw error;
    }
    return connection;
  }

  /** The rest of hello: records the arrival, tells the app it may start, and tells the others. */
  async function greet(connection: Connection): Promise<void> {
    const found = connection;
    const { socket } = connection;
    await recordEvent(db, {
      type: "seat.connected",
      worldId: found.worldId,
      seatId: found.seatId,
      payload: { sessionId: found.sessionId },
    });

    const others = await db
      .select({ id: seats.id, key: seats.key, lastSeq: seats.lastSeq })
      .from(seats)
      .where(eq(seats.worldId, found.worldId));
    const here = await db
      .selectDistinct({ seatId: seatConnections.seatId })
      .from(seatConnections)
      .where(
        and(
          inArray(
            seatConnections.seatId,
            others.map((seat) => seat.id),
          ),
          ne(seatConnections.seatId, found.seatId),
          fresh(),
        ),
      );
    const online = new Set(here.map((row) => row.seatId));
    const mine = others.find((seat) => seat.id === found.seatId);
    const place = await placeOf(db, found.seatId);
    const shown = connection.features.onlineStatus;
    const rest = others
      .filter((seat) => seat.id !== found.seatId)
      .map((seat) => ({
        seat: seat.key,
        name: place.seats.find((known) => known.id === seat.id)?.name ?? null,
        online: shown ? online.has(seat.id) : null,
      }));
    for (const seat of rest)
      if (seat.online !== null) connection.online.set(seat.seat, seat.online);

    const flow = await viewFor(connection);
    tell(socket, {
      type: "ready",
      seat: connection.seat,
      seq: mine?.lastSeq ?? 0,
      // The server's clock, so an app never has to trust its own.
      now: new Date().toISOString(),
      features: connection.features,
      others: rest,
      flow,
    });
    connection.sentFlow = flow.version;
    connection.ready = true;
    pump(connection);
    // In case it changed while this connection wasn't yet ready to be told.
    pushFlow(connection);
    await announce(db, {
      kind: "presence",
      worldId: found.worldId,
      seat: connection.seat,
      online: true,
    });
  }

  /**
   * Clears out connections a dead copy left behind, and tells everyone those seats are gone.
   * A copy that stops normally says so itself. One that crashes can't.
   */
  async function sweepStale(): Promise<void> {
    const stale = await db.execute<{ seat_id: string; world_id: string; key: string }>(sql`
      with gone as (
        delete from seat_connections
        where seen_at <= clock_timestamp() - ${`${STALE_AFTER_MS} milliseconds`}::interval
        returning seat_id
      )
      select distinct s.id as seat_id, s.world_id, s.key
      from gone join seats s on s.id = gone.seat_id`);
    for (const seat of stale) {
      const still = await db.$count(
        seatConnections,
        and(eq(seatConnections.seatId, seat.seat_id), fresh()),
      );
      if (still === 0) {
        await announce(db, {
          kind: "presence",
          worldId: seat.world_id,
          seat: seat.key,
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
        case "continue":
        case "decline":
        case "opened":
        case "answers":
          try {
            const who = connection.participantId;
            if (message.type === "continue") {
              await continueFrom(db, connection.seatId, message.stage, who);
            } else if (message.type === "decline") {
              await decline(db, connection.seatId, message.stage, who);
            } else if (message.type === "opened") {
              await noteOpened(db, connection.seatId, message.stage);
            } else {
              const { seatId } = connection;
              const result = await submitAnswers(db, seatId, message.stage, message.values, who);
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
        case "send": {
          const refused = { type: "error", code: "not-sent", clientId: message.clientId } as const;
          if (!connection.channels.has(message.channel)) {
            tell(socket, refused);
            return;
          }
          if (connection.over) {
            // Their part in the study is over, wherever their seat is.
            tell(socket, { type: "error", code: "closed", clientId: message.clientId });
            return;
          }
          let accepted: Awaited<ReturnType<typeof acceptMessage>>;
          try {
            accepted = await acceptMessage(db, {
              seatId: connection.seatId,
              channelKey: message.channel,
              clientId: message.clientId,
              text: message.text,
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
    pump,
    pushFlow,
    onLiveNews,
    async refresh() {
      await db
        .update(seatConnections)
        .set({ seenAt: sql`clock_timestamp()` })
        .where(eq(seatConnections.copyId, deps.copyId));
      await sweepStale();
    },
    async dropAll() {
      await Promise.all(hub.all().map((connection) => leave(connection, "closed")));
    },
  };
}
