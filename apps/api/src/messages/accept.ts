import {
  arrivalTime,
  delayMs,
  deliverySteps,
  labelFor,
  type MessageContent,
  type MessageKind,
  stateFor,
} from "@eutropia/core";
import {
  type Database,
  deliveries,
  mediations,
  messages,
  recordEvent,
  recordEvents,
  suggestions,
} from "@eutropia/db";
import { and, eq, max, sql } from "drizzle-orm";
import { addJob } from "../jobs.ts";
import { filterHits } from "../mediators/filter.ts";
import { SPELL_CHECK_MARGIN_MS, spellCheckFor } from "../mediators/spell.ts";
import { featuresAt, placeOf } from "../place.ts";
import { scriptAt } from "../scripts.ts";
import { answerWindow, NotAnswerable, openWindow } from "../windows.ts";

/** Thrown for a message sent when the chat isn't open to its sender: before it, or after. */
export class Closed extends Error {
  constructor() {
    super("The chat isn't open.");
  }
}

export interface Accepted {
  messageId: string;
  sentAt: Date;
  /** True if this client id was already recorded, so nothing new was stored. */
  repeat: boolean;
}

/** What the server needs beyond that: when each new delivery comes due, so it can be on time. */
export interface AcceptedWithDue extends Accepted {
  dueAt: Date[];
}

/**
 * Records a message as typed, and a delivery for every seat in the world.
 *
 * The sender's own delivery is due at once. Everyone else's is due by the study's delay rule, and
 * no earlier than the sender's previous message to them, unless the study turns that off.
 * A resend with the same client id records nothing.
 */
export async function acceptMessage(
  db: Database,
  input: {
    seatId: string;
    channelKey: string;
    clientId: string;
    text: string;
    /** The suggested reply it began as. Taken only if it was offered to this seat. */
    suggestion?: { id: string; index: number } | undefined;
    /**
     * The stage the sender's app was showing. Given, the message is taken only while that stage
     * is open, so it's never labelled or kept as part of the round after the one it was written in.
     */
    stage?: string | undefined;
    /**
     * What the message is, and its image or card and marks (ADR 33). Only the server sends
     * anything but plain text: a participant's app can't ask for it.
     */
    kind?: MessageKind;
    content?: MessageContent | null;
    /**
     * A scripted member's line (step 7a). Its time is set by the study, so it arrives as it's
     * posted, outside the delay rule, and it isn't filtered or spell-checked: it's the study's
     * own words.
     */
    scripted?: boolean;
    /**
     * The scripted line asks the person something, which opens the round's window for them to
     * answer it, until `closesAt`.
     */
    opens?: { seatId: string; line: number; closesAt: Date } | undefined;
    /**
     * The person tapped this quick reply. It's taken only as the answer to an open window, and
     * throws `NotAnswerable` if there isn't one, or it's answered already.
     */
    quick?: string | undefined;
    /**
     * The earlier message it quotes. Kept only with replies on, and only for a message of the
     * same round in the same world; otherwise the message goes without its quote.
     */
    replyTo?: string | undefined;
  },
): Promise<AcceptedWithDue> {
  const kind = input.kind ?? "text";
  const content = input.content ?? null;
  const from = await placeOf(db, input.seatId);
  const { study } = from;
  const channelId = from.channels.get(input.channelKey);
  if (!channelId) throw new Error(`This world has no channel called ${input.channelKey}.`);

  return db.transaction(async (tx) => {
    // One message at a time for each sender, so each sees the arrival time of the one before it,
    // and a burst is recorded in the order it was sent.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`seat:${input.seatId}`}))`);

    // A message is taken only from a seat that's in an activity on this channel, while it runs.
    // The seat's stage changes, so it's read here every time and never remembered.
    const [open] = await tx.execute<{ stage_key: string }>(sql`
      select s.stage_key from seats s
      join activity_runs r on r.world_id = s.world_id and r.stage_key = s.stage_key
      where s.id = ${input.seatId} and r.ended_at is null
        and (r.ends_at is null or r.ends_at > clock_timestamp())`);
    const stage = study.flow.find((candidate) => candidate.key === open?.stage_key);
    if (stage?.step !== "activity" || stage.channel !== input.channelKey) throw new Closed();
    if (input.stage !== undefined && input.stage !== stage.key) throw new Closed();
    // The label of the round it was sent in: its state's, or the channel's own.
    const state = stateFor(study, from.cell, stage);
    const label = labelFor(study, input.channelKey, state);

    // A suggestion counts only if it was offered to this seat, and has that many replies.
    let fromSuggestion: { id: string; index: number; offered: string } | null = null;
    if (input.suggestion) {
      const [offered] = await tx
        .select({ items: suggestions.items })
        .from(suggestions)
        .where(and(eq(suggestions.id, input.suggestion.id), eq(suggestions.seatId, input.seatId)));
      const reply = offered?.items[input.suggestion.index];
      if (reply !== undefined) fromSuggestion = { ...input.suggestion, offered: reply };
    }

    let replyTo: string | null = null;
    const sender = from.seats.find((seat) => seat.id === input.seatId);
    const replies = input.scripted || (sender && featuresAt(from, sender.key, stage).replies);
    if (input.replyTo && replies) {
      const [quoted] = await tx.execute<{ id: string }>(sql`
        select m.id from messages m join seats s on s.id = m.from_seat_id
        where m.id = ${input.replyTo} and m.stage_key = ${stage.key}
          and s.world_id = ${from.worldId}`);
      replyTo = quoted?.id ?? null;
    }

    const [message] = await tx
      .insert(messages)
      .values({
        channelId,
        fromSeatId: input.seatId,
        clientId: input.clientId,
        // Each round is a stage of its own, so this says which round's chat it was sent in.
        stageKey: stage.key,
        text: input.text,
        kind,
        content,
        suggestionId: fromSuggestion?.id ?? null,
        suggestionIndex: fromSuggestion?.index ?? null,
        replyTo,
      })
      .onConflictDoNothing({ target: [messages.fromSeatId, messages.clientId] })
      .returning({ id: messages.id, sentAt: messages.sentAt });

    if (!message) {
      const [first] = await tx
        .select({ id: messages.id, sentAt: messages.sentAt })
        .from(messages)
        .where(and(eq(messages.fromSeatId, input.seatId), eq(messages.clientId, input.clientId)));
      if (!first) throw new Error("A message conflicted with one that can't be found.");
      // A quick reply's client id is its round's, so this is a second tap.
      if (input.quick !== undefined) throw new NotAnswerable();
      return { messageId: first.id, sentAt: first.sentAt, repeat: true, dueAt: [] };
    }

    // A scripted question opens the window. Anything else the person sends in the round answers
    // it, if it's open and nothing has yet. A quick reply has to.
    if (input.opens) {
      await openWindow(tx, {
        worldId: from.worldId,
        seatId: input.opens.seatId,
        stageKey: stage.key,
        line: input.opens.line,
        askedBy: message.id,
        openedAt: message.sentAt,
        closesAt: input.opens.closesAt,
      });
    } else if (!input.scripted) {
      const answered = await answerWindow(tx, {
        worldId: from.worldId,
        seatId: input.seatId,
        stageKey: stage.key,
        messageId: message.id,
        sentAt: message.sentAt,
        quick: input.quick,
      });
      if (!answered && input.quick !== undefined) throw new NotAnswerable();
    }

    if (fromSuggestion) {
      await recordEvent(tx, {
        type: "suggestion.used",
        worldId: from.worldId,
        seatId: input.seatId,
        payload: {
          suggestionId: fromSuggestion.id,
          index: fromSuggestion.index,
          changed: input.text !== fromSuggestion.offered,
        },
      });
    }

    // The filters read what was typed, before anything else could change it. A match is written
    // down either way. A withheld message goes to its sender alone, and isn't told so.
    const hits = input.scripted ? [] : filterHits(study, input.channelKey, state, input.text);
    const withheld = hits.some((hit) => hit.action === "withhold");
    if (hits.length > 0) {
      await tx.insert(mediations).values(
        hits.map((hit) => ({
          messageId: message.id,
          mediator: hit.mediator,
          kind: "filter",
          status: hit.action === "withhold" ? "withheld" : "flagged",
          matched: hit.matched,
          doneAt: sql`now()`,
        })),
      );
      await recordEvents(
        tx,
        hits.map((hit) => ({
          type: "message.flagged" as const,
          worldId: from.worldId,
          seatId: input.seatId,
          payload: {
            messageId: message.id,
            mediator: hit.mediator,
            action: hit.action,
            count: hit.matched.length,
          },
        })),
      );
    }

    const ms = input.scripted ? 0 : delayMs(study.delay, input.text);
    // In a scripted round with read ticks, the members read the person's message when the
    // script says: a time after their copy arrives, or never.
    const script = input.scripted ? null : scriptAt(from, stage);
    const read =
      script && sender && featuresAt(from, sender.key, stage).readMarks ? script.read : null;
    const readAt = (deliverAt: Date) =>
      read && read !== "never" ? new Date(deliverAt.getTime() + read.after * 1000) : null;

    const rows = [];
    for (const seat of from.seats) {
      const seatId = seat.id;
      if (withheld && seatId !== input.seatId) continue;
      // A seat with labels off in this round gets none, and none is stored: a delivery is what
      // was shown.
      const shown = featuresAt(from, seat.key, stage).messageLabels ? label : null;
      // The sender's own copy is due at once, and so is everyone's copy of a scripted line.
      if (seatId === input.seatId || input.scripted) {
        rows.push({
          messageId: message.id,
          toSeatId: seatId,
          text: input.text,
          kind,
          content,
          label: shown,
          steps: [],
          ruleAt: message.sentAt,
          deliverAt: message.sentAt,
        });
        continue;
      }
      const ruleAt = arrivalTime(message.sentAt, ms, null);
      let previous: Date | null = null;
      if (study.keepOrder) {
        const [latest] = await tx
          .select({ at: max(deliveries.deliverAt) })
          .from(deliveries)
          .innerJoin(messages, eq(messages.id, deliveries.messageId))
          .where(and(eq(deliveries.toSeatId, seatId), eq(messages.fromSeatId, input.seatId)));
        previous = latest?.at ?? null;
      }
      const deliverAt = arrivalTime(message.sentAt, ms, previous);
      rows.push({
        messageId: message.id,
        toSeatId: seatId,
        // As typed. A spell-check may change it before it's released.
        text: input.text,
        kind,
        content,
        label: shown,
        steps: deliverySteps(study.delay, ms, ruleAt, deliverAt),
        ruleAt,
        deliverAt,
        readAt: readAt(deliverAt),
      });
    }
    const made = await tx.insert(deliveries).values(rows).returning({
      id: deliveries.id,
      toSeatId: deliveries.toSeatId,
      ruleAt: deliveries.ruleAt,
      deliverAt: deliveries.deliverAt,
    });

    // A spell-check, if one runs here, has until shortly before the first other copy is due by
    // the delay rule. A withheld message reaches nobody else, so it has none. Its job runs on
    // its own; the rows it changes were all made just now, so nothing here waits on it.
    const spellCheck =
      withheld || input.scripted ? null : spellCheckFor(study, input.channelKey, state);
    const others = made.filter((delivery) => delivery.toSeatId !== input.seatId);
    if (spellCheck && others.length > 0) {
      const ruleAt = Math.min(...others.map((delivery) => delivery.ruleAt.getTime()));
      await tx.insert(mediations).values({
        messageId: message.id,
        mediator: spellCheck.key,
        kind: "spell-check",
        status: "pending",
        dueBy: new Date(ruleAt - SPELL_CHECK_MARGIN_MS),
      });
      await addJob(tx, { kind: "spell", seatId: input.seatId, messageId: message.id });
    }

    // One trip to the database for the whole record of this message.
    await recordEvents(tx, [
      {
        type: "message.sent",
        worldId: from.worldId,
        seatId: input.seatId,
        payload: { messageId: message.id, channelId, length: input.text.length },
      },
      ...made.map((delivery) => ({
        type: "delivery.created" as const,
        worldId: from.worldId,
        seatId: input.seatId,
        payload: {
          deliveryId: delivery.id,
          messageId: message.id,
          ruleAt: delivery.ruleAt.toISOString(),
          deliverAt: delivery.deliverAt.toISOString(),
        },
      })),
    ]);

    return {
      messageId: message.id,
      sentAt: message.sentAt,
      repeat: false,
      // The sender's own copy is due already, so it needs no timer.
      dueAt: made
        .filter((delivery) => delivery.toSeatId !== input.seatId)
        .map((delivery) => delivery.deliverAt),
    };
  });
}
