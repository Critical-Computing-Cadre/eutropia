import { type Database, messages, reactions, seats, type Transaction } from "@eutropia/db";
import { and, eq, sql } from "drizzle-orm";
import { announce } from "./hub.ts";
import { Closed } from "./messages/accept.ts";
import { featuresAt, placeOf } from "./place.ts";

/** A reaction the server won't keep: to a message the seat can't react to. */
export class NotReactable extends Error {}

/**
 * A seat reacts to a message, changes its reaction, or takes it back (`emoji` null). Each is a
 * row of its own (ADR 39). Only a message of the round the seat is in now, in its own world, and
 * only with reactions on. Throws `Closed` once that round is over, and `NotReactable` otherwise.
 */
export async function react(
  db: Database,
  seatId: string,
  input: { stage: string; messageId: string; emoji: string | null },
): Promise<void> {
  const place = await placeOf(db, seatId);
  const [found] = await db
    .select({ stage: messages.stageKey, now: seats.stageKey })
    .from(messages)
    .innerJoin(seats, eq(seats.id, seatId))
    .where(
      and(
        eq(messages.id, input.messageId),
        sql`(select s.world_id from seats s where s.id = ${messages.fromSeatId}) = ${place.worldId}`,
      ),
    );
  if (!found) throw new NotReactable();
  if (found.now !== input.stage || found.stage !== input.stage) throw new Closed();
  const stage = place.study.flow.find((candidate) => candidate.key === input.stage);
  if (!featuresAt(place, place.key, stage).reactions) throw new NotReactable();
  await addReaction(db, place.worldId, seatId, input.messageId, input.emoji);
}

/** Keeps one reaction, and tells the world's connections. A scripted member's comes here too. */
export async function addReaction(
  db: Database | Transaction,
  worldId: string,
  seatId: string,
  messageId: string,
  emoji: string | null,
): Promise<void> {
  await db.insert(reactions).values({ messageId, seatId, emoji });
  await announce(db, { kind: "reactions", worldId, messageId });
}

/**
 * Each message's reactions now: every seat's latest, unless it was taken back, oldest first, with
 * the seat's key. Messages with none aren't in the map.
 */
export async function reactionsOf(
  db: Database,
  messageIds: string[],
): Promise<Map<string, { seat: string; emoji: string }[]>> {
  const found = new Map<string, { seat: string; emoji: string }[]>();
  if (messageIds.length === 0) return found;
  const ids = sql.join(
    messageIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  // Each seat's latest row, then those still standing, in the order they were made.
  const rows = await db.execute<{ message_id: string; seat: string; emoji: string }>(sql`
    select message_id, seat, emoji from (
      select distinct on (r.message_id, r.seat_id) r.message_id, s.key as seat, r.emoji, r.at, r.id
      from reactions r join seats s on s.id = r.seat_id
      where r.message_id in (${ids})
      order by r.message_id, r.seat_id, r.at desc, r.id desc
    ) latest
    where emoji is not null
    order by at, id`);
  for (const row of rows) {
    found.set(row.message_id, [
      ...(found.get(row.message_id) ?? []),
      { seat: row.seat, emoji: row.emoji },
    ]);
  }
  return found;
}

/** The messages delivered to a seat that have had a reaction, for telling it on coming back. */
export async function reactedFor(db: Database, seatId: string): Promise<string[]> {
  const rows = await db.execute<{ message_id: string }>(sql`
    select distinct r.message_id from reactions r
    join deliveries d on d.message_id = r.message_id
    where d.to_seat_id = ${seatId} and d.seq is not null`);
  return rows.map((row) => row.message_id);
}
