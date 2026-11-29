import { channels, type Database, deliveries, messages, seats } from "@moshi/db";
import { and, asc, eq, gt, isNotNull } from "drizzle-orm";

/** One numbered thing a seat is sent. Only deliveries for now; stage changes come later. */
export interface Item {
  seq: number;
  kind: "delivery";
  delivery: {
    messageId: string;
    /** Set only on the sender's own copy, so their app can match it to what they typed. */
    clientId: string | null;
    fromRole: string;
    channelKey: string;
    text: string;
    label: string | null;
    sentAt: string;
    deliverAt: string;
  };
}

/** Everything released to a seat after a number, in order. For new arrivals and for coming back. */
export async function readSince(
  db: Database,
  seatId: string,
  after: number,
  limit = 200,
): Promise<Item[]> {
  const rows = await db
    .select({
      seq: deliveries.seq,
      messageId: messages.id,
      clientId: messages.clientId,
      fromSeatId: messages.fromSeatId,
      fromRole: seats.role,
      channelKey: channels.key,
      text: deliveries.text,
      label: deliveries.label,
      sentAt: messages.sentAt,
      deliverAt: deliveries.deliverAt,
    })
    .from(deliveries)
    .innerJoin(messages, eq(messages.id, deliveries.messageId))
    .innerJoin(seats, eq(seats.id, messages.fromSeatId))
    .innerJoin(channels, eq(channels.id, messages.channelId))
    .where(
      and(eq(deliveries.toSeatId, seatId), isNotNull(deliveries.seq), gt(deliveries.seq, after)),
    )
    .orderBy(asc(deliveries.seq))
    .limit(limit);

  return rows.map((row) => ({
    // The filter above leaves only numbered rows.
    seq: row.seq ?? 0,
    kind: "delivery",
    delivery: {
      messageId: row.messageId,
      clientId: row.fromSeatId === seatId ? row.clientId : null,
      fromRole: row.fromRole,
      channelKey: row.channelKey,
      text: row.text,
      label: row.label,
      sentAt: row.sentAt.toISOString(),
      deliverAt: row.deliverAt.toISOString(),
    },
  }));
}
