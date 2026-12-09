import { type Item, languageOf, type MessageKind, shownContent } from "@eutropia/core";
import { channels, type Database, deliveries, messages, seats } from "@eutropia/db";
import { and, asc, eq, gt, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { featuresAt, type Place, placeOf } from "../place.ts";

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
      replyTo: messages.replyTo,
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

  // An image or a card needs the study, to say where the image is and what the card says, and
  // so do the seat's own message, to say whether it has ticks, and a reply, for a card's title.
  const own = rows.filter((row) => row.fromSeatId === seatId);
  const place =
    own.length > 0 || rows.some((row) => row.content !== null || row.replyTo !== null)
      ? await placeOf(db, seatId)
      : null;
  const ticks = place ? await ticksOf(db, place, seatId, own) : new Map();
  const quotes = await quotesOf(
    db,
    place,
    seatId,
    rows.flatMap((row) => (row.replyTo ? [row.replyTo] : [])),
  );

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
      content:
        place && row.content !== null
          ? shownContent(
              place.study,
              place.versionId,
              row.kind,
              row.content,
              languageOf(place.study, place.cell),
            )
          : null,
      ticks: ticks.get(row.messageId) ?? null,
      replyTo: row.replyTo ? (quotes.get(row.replyTo) ?? null) : null,
    },
  }));
}

type Ticks = { deliveredAt: string | null; readAt: string | null };

/**
 * The ticks on a seat's own messages, where it has read ticks: delivered when the last of the
 * others' copies is due, and read when the last of them was read, or null if any never is.
 * Worked out from what's stored, so coming back shows the same ticks.
 */
async function ticksOf(
  db: Database,
  place: Place,
  seatId: string,
  own: { messageId: string; stage: string | null }[],
): Promise<Map<string, Ticks>> {
  const ticked = own.filter((row) => {
    const stage = place.study.flow.find((candidate) => candidate.key === row.stage);
    return featuresAt(place, place.key, stage).readMarks;
  });
  const found = new Map<string, Ticks>();
  if (ticked.length === 0) return found;
  const others = await db
    .select({
      messageId: deliveries.messageId,
      deliveredAt: sql<Date | null>`max(${deliveries.deliverAt})`.mapWith(deliveries.deliverAt),
      readAt: sql<Date | null>`case when bool_and(${deliveries.readAt} is not null)
        then max(${deliveries.readAt}) end`.mapWith(deliveries.readAt),
    })
    .from(deliveries)
    .where(
      and(
        inArray(
          deliveries.messageId,
          ticked.map((row) => row.messageId),
        ),
        ne(deliveries.toSeatId, seatId),
      ),
    )
    .groupBy(deliveries.messageId);
  for (const row of ticked) found.set(row.messageId, { deliveredAt: null, readAt: null });
  for (const row of others) {
    found.set(row.messageId, {
      deliveredAt: row.deliveredAt?.toISOString() ?? null,
      readAt: row.readAt?.toISOString() ?? null,
    });
  }
  return found;
}

type Quote = { messageId: string; fromSeat: string; text: string; kind: MessageKind };

/** The messages quoted by replies, as this seat was shown them: who sent each, and its words. */
async function quotesOf(
  db: Database,
  place: Place | null,
  seatId: string,
  messageIds: string[],
): Promise<Map<string, Quote>> {
  const found = new Map<string, Quote>();
  if (messageIds.length === 0) return found;
  const rows = await db
    .select({
      messageId: messages.id,
      fromSeat: seats.key,
      text: deliveries.text,
      kind: messages.kind,
      card: sql<string | null>`${messages.content}->>'card'`,
    })
    .from(messages)
    .innerJoin(seats, eq(seats.id, messages.fromSeatId))
    .innerJoin(
      deliveries,
      and(eq(deliveries.messageId, messages.id), eq(deliveries.toSeatId, seatId)),
    )
    .where(inArray(messages.id, [...new Set(messageIds)]));
  for (const { card, ...row } of rows) {
    // A card with no words is quoted by its title, as the bubble shows it.
    const title = card ? (place?.study.cards?.[card]?.title ?? "") : "";
    found.set(row.messageId, { ...row, text: row.text || title });
  }
  return found;
}
