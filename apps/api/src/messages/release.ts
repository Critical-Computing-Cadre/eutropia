import { type Database, deliveries, recordEvents, type Transaction } from "@eutropia/db";
import { isNull, min, sql } from "drizzle-orm";
import { settleLate } from "../mediators/spell.ts";

/** The Postgres channel on which copies of the server tell each other a seat has something new. */
export const SEAT_NEWS = "eutropia_seat";

export interface Released {
  deliveryId: string;
  seatId: string;
  worldId: string;
  /** The delivery's number in its seat's sequence. */
  seq: number;
}

/**
 * Releases every delivery that's due, numbers each in its seat's sequence, and tells every copy
 * of the server which seats have something new.
 *
 * It works a seat at a time. It first takes a shared lock on each world with something due,
 * waiting for any change to that world's flow to finish, so a world is always locked before its
 * seats. Then it locks each seat in those worlds that has something due, skipping any seat
 * another copy is already working on. That's what stops two copies from giving one seat the same
 * number twice, or numbers out of arrival order. A skipped seat is picked up by whoever holds it,
 * or by the next pass.
 *
 * Lock order: worlds (key share), seats, mediations, deliveries.
 */
export async function releaseDue(
  db: Database,
  /** Runs inside the same transaction, with what was released: work that has to follow it. */
  then?: (tx: Transaction, released: Released[]) => Promise<void>,
): Promise<Released[]> {
  return db.transaction(async (tx) => {
    // The time is read once and used for every row. Asking the clock per row would let two
    // deliveries due at the same instant fall either side of "now", and the later-sent one be
    // numbered first.
    const [clock] = await tx.execute<{ now: string }>(sql`select clock_timestamp()::text as now`);
    const now = sql`${clock?.now ?? ""}::timestamptz`;

    // Lock order: a world, then its seats (see docs/architecture.md). The events written below
    // need a "key share" lock on each world, and a change to a world's flow holds "for update" on
    // it while it updates a seat. Taking the worlds' lock first, before any seat, means this waits
    // for such a change to finish instead of holding the seat it needs. "Key share" is the weakest
    // lock, the one the events' foreign key takes anyway, so passes never wait for each other.
    const worlds = await tx.execute<{ id: string }>(sql`
      select w.id from worlds w
      where w.id in (
        -- Starts from what's due, which has an index, not from every seat there is.
        select s.world_id from seats s join deliveries d on d.to_seat_id = s.id
        where d.released_at is null and d.deliver_at <= ${now}
      )
      order by w.id
      for key share`);
    if (worlds.length === 0) return [];
    const worldIds = sql.join(
      worlds.map((world) => sql`${world.id}::uuid`),
      sql`, `,
    );

    // "No key update" is the lock an ordinary update takes. A plain "for update" would also
    // collide with a message being accepted for that seat, and skip seats for no reason. Only
    // seats in the worlds locked above: one whose world isn't would break the order.
    const locked = await tx.execute<{ id: string }>(sql`
      select s.id from seats s
      where s.world_id in (${worldIds}) and s.id in (
        select d.to_seat_id from deliveries d
        where d.released_at is null and d.deliver_at <= ${now}
      )
      order by s.id
      for no key update skip locked`);
    if (locked.length === 0) return [];
    const seatIds = sql.join(
      locked.map((seat) => sql`${seat.id}::uuid`),
      sql`, `,
    );

    // Then mediations, then deliveries. A spell-check still running on a message that's due is
    // too late: it's settled so, and the message goes as typed. The spell job takes the same
    // order (a world, a mediation, its deliveries), and it changes a copy only if it settled the
    // mediation itself, so a copy is never changed once it's out.
    await settleLate(tx, seatIds, now);

    const released = await tx.execute<{
      delivery_id: string;
      seat_id: string;
      world_id: string;
      seq: string;
    }>(sql`
      with due as (
        select d.id, d.to_seat_id,
          row_number() over (
            partition by d.to_seat_id order by d.deliver_at, m.sent_at, d.id
          ) as n
        from deliveries d join messages m on m.id = d.message_id
        where d.to_seat_id in (${seatIds})
          and d.released_at is null and d.deliver_at <= ${now}
      ), numbered as (
        update deliveries d
        set released_at = clock_timestamp(), seq = s.last_seq + due.n
        from due join seats s on s.id = due.to_seat_id
        where d.id = due.id
        returning d.id, d.to_seat_id, d.seq
      ), bumped as (
        update seats s set last_seq = top.seq
        from (select to_seat_id, max(seq) as seq from numbered group by to_seat_id) top
        where s.id = top.to_seat_id
        returning s.id, s.world_id, s.last_seq
      ), told as (
        -- Ids only, never the words. Whoever holds the seat's connection reads the rest itself.
        select pg_notify(${SEAT_NEWS}, json_build_object(
          'seatId', id, 'worldId', world_id, 'seq', last_seq
        )::text) from bumped
      )
      select n.id as delivery_id, n.to_seat_id as seat_id, b.world_id, n.seq
      from numbered n join bumped b on b.id = n.to_seat_id, (select count(*) from told) t
      order by n.to_seat_id, n.seq`);

    const result = released.map((row) => ({
      deliveryId: row.delivery_id,
      seatId: row.seat_id,
      worldId: row.world_id,
      seq: Number(row.seq),
    }));
    await recordEvents(
      tx,
      result.map((r) => ({
        type: "delivery.released" as const,
        worldId: r.worldId,
        seatId: r.seatId,
        payload: { deliveryId: r.deliveryId, seq: r.seq },
      })),
    );
    if (then) await then(tx, result);
    return result;
  });
}

/** When the next held delivery is due, or null if nothing is waiting. */
export async function nextDue(db: Database): Promise<Date | null> {
  const [next] = await db
    .select({ at: min(deliveries.deliverAt) })
    .from(deliveries)
    .where(isNull(deliveries.releasedAt));
  return next?.at ?? null;
}
