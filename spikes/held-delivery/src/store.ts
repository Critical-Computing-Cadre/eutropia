import { arrivalTime, type DelayRule, delayMs } from "@moshi/core";
import type postgres from "postgres";
import { type Delivery, NOTIFY_CHANNEL } from "./protocol.ts";

type Sql = postgres.Sql;

export async function addSeat(sql: Sql, world: string, seat: string): Promise<void> {
  await sql`
    insert into spike_seats (world_id, seat) values (${world}, ${seat})
    on conflict do nothing`;
}

export interface Accept {
  messageId: string;
  /** When each new delivery is due. Empty for a resend. */
  dueAt: Date[];
}

/**
 * Records a message, and a held delivery for everyone else in the world.
 *
 * A resend with the same client id records nothing and returns the first one's id.
 */
export async function acceptMessage(
  sql: Sql,
  rule: DelayRule,
  input: { world: string; seat: string; clientId: string; text: string },
): Promise<Accept> {
  return sql.begin(async (tx) => {
    // One message at a time for each sender, so each sees the arrival time of the one before it.
    await tx`select pg_advisory_xact_lock(hashtext(${`${input.world}:${input.seat}`}))`;

    const inserted = await tx<{ id: string; sent_at: Date }[]>`
      insert into spike_messages (world_id, from_seat, client_id, text)
      values (${input.world}, ${input.seat}, ${input.clientId}, ${input.text})
      on conflict (world_id, from_seat, client_id) do nothing
      returning id, sent_at`;
    const message = inserted[0];
    if (!message) {
      const existing = await tx<{ id: string }[]>`
        select id from spike_messages
        where world_id = ${input.world} and from_seat = ${input.seat} and client_id = ${input.clientId}`;
      const first = existing[0];
      if (!first) throw new Error("A message conflicted with one that can't be found.");
      return { messageId: first.id, dueAt: [] };
    }

    const others = await tx<{ seat: string }[]>`
      select seat from spike_seats where world_id = ${input.world} and seat <> ${input.seat}`;
    const delay = delayMs(rule, input.text);
    const dueAt: Date[] = [];
    for (const { seat } of others) {
      const previous = await tx<{ latest: Date | null }[]>`
        select max(d.deliver_at) as latest
        from spike_deliveries d join spike_messages m on m.id = d.message_id
        where d.world_id = ${input.world} and d.to_seat = ${seat} and m.from_seat = ${input.seat}`;
      const due = arrivalTime(message.sent_at, delay, previous[0]?.latest ?? null);
      await tx`
        insert into spike_deliveries (message_id, world_id, to_seat, deliver_at)
        values (${message.id}, ${input.world}, ${seat}, ${due})`;
      dueAt.push(due);
    }
    return { messageId: message.id, dueAt };
  });
}

/**
 * Releases every held delivery that is due, and tells every copy about each one.
 *
 * It is one statement, so two copies can't release the same delivery: the second waits for the
 * first, then finds nothing left to do. Notifications go out in the order messages should arrive.
 */
export async function releaseDue(sql: Sql): Promise<number> {
  const rows = await sql`
    with due as (
      update spike_deliveries d set released_at = now()
      from spike_messages m
      where m.id = d.message_id and d.released_at is null and d.deliver_at <= now()
      returning d.id, d.world_id, d.to_seat, d.deliver_at, m.sent_at
    ), ordered as (
      select * from due order by deliver_at, sent_at
    )
    select pg_notify(
      ${NOTIFY_CHANNEL},
      json_build_object('id', id, 'world', world_id, 'seat', to_seat)::text
    ) from ordered`;
  return rows.length;
}

interface DeliveryRow {
  id: string;
  message_id: string;
  from_seat: string;
  text: string;
  sent_at: Date;
  deliver_at: Date;
}

function toDelivery(row: DeliveryRow): Delivery & { id: string } {
  return {
    id: row.id,
    type: "delivery",
    messageId: row.message_id,
    fromSeat: row.from_seat,
    text: row.text,
    sentAt: row.sent_at.toISOString(),
    deliverAt: row.deliver_at.toISOString(),
  };
}

export async function readDelivery(
  sql: Sql,
  id: string,
): Promise<(Delivery & { id: string }) | null> {
  const rows = await sql<DeliveryRow[]>`
    select d.id, d.message_id, m.from_seat, m.text, m.sent_at, d.deliver_at
    from spike_deliveries d join spike_messages m on m.id = d.message_id
    where d.id = ${id} and d.released_at is not null`;
  const row = rows[0];
  return row ? toDelivery(row) : null;
}

/**
 * Everything released for a seat from a time on, oldest first. For someone coming back.
 *
 * It includes that moment itself: a short message that waited for a long one is due at exactly
 * the same time, so leaving the moment out would lose it. The client drops what it already has.
 */
export async function releasedSince(
  sql: Sql,
  world: string,
  seat: string,
  after: Date,
): Promise<(Delivery & { id: string })[]> {
  const rows = await sql<DeliveryRow[]>`
    select d.id, d.message_id, m.from_seat, m.text, m.sent_at, d.deliver_at
    from spike_deliveries d join spike_messages m on m.id = d.message_id
    where d.world_id = ${world} and d.to_seat = ${seat}
      and d.released_at is not null and d.deliver_at >= ${after}
    order by d.deliver_at, m.sent_at`;
  return rows.map(toDelivery);
}
