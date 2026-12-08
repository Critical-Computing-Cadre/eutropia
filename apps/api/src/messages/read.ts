import { type Item, shownContent } from "@eutropia/core";
import { channels, type Database, deliveries, messages, seats } from "@eutropia/db";
import { and, asc, eq, gt, isNotNull } from "drizzle-orm";
import { placeOf } from "../place.ts";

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
      fromSeat: seats.key,
      channelKey: channels.key,
      stage: messages.stageKey,
      text: deliveries.text,
      label: deliveries.label,
      kind: deliveries.kind,
      content: deliveries.content,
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

  // Only an image or a card needs the study, to say where the image is and what the card says.
  const place = rows.some((row) => row.content !== null) ? await placeOf(db, seatId) : null;

  return rows.map((row) => ({
    // The filter above leaves only numbered rows.
    seq: row.seq ?? 0,
    kind: "delivery",
    delivery: {
      messageId: row.messageId,
      clientId: row.fromSeatId === seatId ? row.clientId : null,
      fromSeat: row.fromSeat,
      channelKey: row.channelKey,
      stage: row.stage,
      text: row.text,
      label: row.label,
      sentAt: row.sentAt.toISOString(),
      deliverAt: row.deliverAt.toISOString(),
      kind: row.kind,
      content: place ? shownContent(place.study, place.versionId, row.kind, row.content) : null,
    },
  }));
}
