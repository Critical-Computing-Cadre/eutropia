import { arrivalTime, delayMs, deliverySteps } from "@moshi/core";
import {
  channels,
  type Database,
  deliveries,
  messages,
  readDefinition,
  recordEvent,
  recordEvents,
  seats,
  worlds,
} from "@moshi/db";
import { and, eq, max, sql } from "drizzle-orm";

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
  input: { seatId: string; channelKey: string; clientId: string; text: string },
): Promise<AcceptedWithDue> {
  const [from] = await db
    .select({ worldId: seats.worldId, versionId: worlds.studyVersionId })
    .from(seats)
    .innerJoin(worlds, eq(worlds.id, seats.worldId))
    .where(eq(seats.id, input.seatId));
  if (!from) throw new Error(`There's no seat ${input.seatId}.`);
  const study = await readDefinition(db, from.versionId);

  return db.transaction(async (tx) => {
    // One message at a time for each sender, so each sees the arrival time of the one before it,
    // and a burst is recorded in the order it was sent.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`seat:${input.seatId}`}))`);

    const [channel] = await tx
      .select({ id: channels.id })
      .from(channels)
      .where(and(eq(channels.worldId, from.worldId), eq(channels.key, input.channelKey)));
    if (!channel) throw new Error(`This world has no channel called ${input.channelKey}.`);

    const [message] = await tx
      .insert(messages)
      .values({
        channelId: channel.id,
        fromSeatId: input.seatId,
        clientId: input.clientId,
        text: input.text,
      })
      .onConflictDoNothing({ target: [messages.fromSeatId, messages.clientId] })
      .returning({ id: messages.id, sentAt: messages.sentAt });

    if (!message) {
      const [first] = await tx
        .select({ id: messages.id, sentAt: messages.sentAt })
        .from(messages)
        .where(and(eq(messages.fromSeatId, input.seatId), eq(messages.clientId, input.clientId)));
      if (!first) throw new Error("A message conflicted with one that can't be found.");
      return { messageId: first.id, sentAt: first.sentAt, repeat: true, dueAt: [] };
    }

    const everyone = await tx
      .select({ id: seats.id })
      .from(seats)
      .where(eq(seats.worldId, from.worldId));
    const ms = delayMs(study.delay, input.text);

    const rows = [];
    for (const seat of everyone) {
      if (seat.id === input.seatId) {
        rows.push({
          messageId: message.id,
          toSeatId: seat.id,
          text: input.text,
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
          .where(and(eq(deliveries.toSeatId, seat.id), eq(messages.fromSeatId, input.seatId)));
        previous = latest?.at ?? null;
      }
      const deliverAt = arrivalTime(message.sentAt, ms, previous);
      rows.push({
        messageId: message.id,
        toSeatId: seat.id,
        // No mediator changes the text yet. When one does, this is where its result goes.
        text: input.text,
        steps: deliverySteps(study.delay, ms, ruleAt, deliverAt),
        ruleAt,
        deliverAt,
      });
    }
    const made = await tx.insert(deliveries).values(rows).returning({
      id: deliveries.id,
      ruleAt: deliveries.ruleAt,
      deliverAt: deliveries.deliverAt,
    });

    await recordEvent(tx, {
      type: "message.sent",
      worldId: from.worldId,
      seatId: input.seatId,
      payload: { messageId: message.id, channelId: channel.id, length: input.text.length },
    });
    await recordEvents(
      tx,
      made.map((delivery) => ({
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
    );

    return {
      messageId: message.id,
      sentAt: message.sentAt,
      repeat: false,
      dueAt: made.map((delivery) => delivery.deliverAt),
    };
  });
}
