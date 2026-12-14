import type { Stage } from "@eutropia/core";
import { type Database, messages, seats } from "@eutropia/db";
import { and, eq, sql } from "drizzle-orm";
import { Closed } from "./messages/accept.ts";
import { type Place, placeOf } from "./place.ts";

/** Something asked of a message the seat can't act on: not in its world, or not allowed. */
export class NotAllowed extends Error {}

/**
 * A message the seat is acting on, by reacting, forwarding or opening its card: it has to be in
 * the seat's world, and of the round the seat is in now, while that round runs. Throws
 * `NotAllowed` for a message the seat's world doesn't have, and `Closed` for one of another round,
 * or once the round's time is up, even before the server has ended it, as `acceptMessage` does.
 */
export async function roundMessage(
  db: Database,
  seatId: string,
  stageKey: string,
  messageId: string,
): Promise<{
  place: Place;
  stage: Stage | undefined;
  kind: string;
  card: string | null;
}> {
  const place = await placeOf(db, seatId);
  const [found] = await db
    .select({
      stage: messages.stageKey,
      now: seats.stageKey,
      kind: messages.kind,
      card: sql<string | null>`${messages.content}->>'card'`,
      running: sql<boolean>`exists(
        select 1 from activity_runs r
        where r.world_id = ${place.worldId} and r.stage_key = ${stageKey} and r.ended_at is null
          and (r.ends_at is null or r.ends_at > clock_timestamp()))`,
    })
    .from(messages)
    .innerJoin(seats, eq(seats.id, seatId))
    .where(
      and(
        eq(messages.id, messageId),
        sql`(select s.world_id from seats s where s.id = ${messages.fromSeatId}) = ${place.worldId}`,
      ),
    );
  if (!found) throw new NotAllowed();
  if (found.now !== stageKey || found.stage !== stageKey || !found.running) throw new Closed();
  const stage = place.study.flow.find((candidate) => candidate.key === stageKey);
  return { place, stage, kind: found.kind, card: found.card };
}
