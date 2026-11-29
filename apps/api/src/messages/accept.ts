import { arrivalTime, delayMs, deliverySteps } from "@eutropia/core";
import {
  channels,
  type Database,
  deliveries,
  messages,
  readDefinition,
  recordEvents,
  seats,
  worlds,
} from "@eutropia/db";
import type { StudyDefinition } from "@eutropia/study-files";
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
  const from = await placeOf(db, input.seatId);
  const { study } = from;
  const channelId = from.channels.get(input.channelKey);
  if (!channelId) throw new Error(`This world has no channel called ${input.channelKey}.`);

  return db.transaction(async (tx) => {
    // One message at a time for each sender, so each sees the arrival time of the one before it,
    // and a burst is recorded in the order it was sent.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`seat:${input.seatId}`}))`);

    const [message] = await tx
      .insert(messages)
      .values({
        channelId,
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

    const ms = delayMs(study.delay, input.text);

    const rows = [];
    for (const seatId of from.seatIds) {
      if (seatId === input.seatId) {
        rows.push({
          messageId: message.id,
          toSeatId: seatId,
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
          .where(and(eq(deliveries.toSeatId, seatId), eq(messages.fromSeatId, input.seatId)));
        previous = latest?.at ?? null;
      }
      const deliverAt = arrivalTime(message.sentAt, ms, previous);
      rows.push({
        messageId: message.id,
        toSeatId: seatId,
        // No mediator changes the text yet. When one does, this is where its result goes.
        text: input.text,
        steps: deliverySteps(study.delay, ms, ruleAt, deliverAt),
        ruleAt,
        deliverAt,
      });
    }
    const made = await tx.insert(deliveries).values(rows).returning({
      id: deliveries.id,
      toSeatId: deliveries.toSeatId,
      ruleAt: deliveries.ruleAt,
      deliverAt: deliveries.deliverAt,
    });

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

/** What a seat's world looks like, as far as accepting a message needs to know. */
interface Place {
  worldId: string;
  study: StudyDefinition;
  /** Channel ids by key. */
  channels: Map<string, string>;
  /** Every seat in the world, the sender's included. */
  seatIds: string[];
}

/**
 * Remembered per seat, because it's read for every message and doesn't change: a world runs one
 * frozen version of its study, and its seats and channels are made with it. When seats can join a
 * world later, this has to forget that world.
 */
const places = new Map<string, Place>();

async function placeOf(db: Database, seatId: string): Promise<Place> {
  const known = places.get(seatId);
  if (known) return known;

  const [seat] = await db
    .select({ worldId: seats.worldId, versionId: worlds.studyVersionId })
    .from(seats)
    .innerJoin(worlds, eq(worlds.id, seats.worldId))
    .where(eq(seats.id, seatId));
  if (!seat) throw new Error(`There's no seat ${seatId}.`);

  const study = await readDefinition(db, seat.versionId);
  const inWorld = await db.select().from(channels).where(eq(channels.worldId, seat.worldId));
  const everyone = await db
    .select({ id: seats.id })
    .from(seats)
    .where(eq(seats.worldId, seat.worldId));
  const place: Place = {
    worldId: seat.worldId,
    study,
    channels: new Map(inWorld.map((channel) => [channel.key, channel.id])),
    seatIds: everyone.map((other) => other.id),
  };
  places.set(seatId, place);
  return place;
}
