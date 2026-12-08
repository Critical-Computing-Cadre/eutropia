import { type Database, deliveries, messages, recordEvent } from "@eutropia/db";
import { and, eq, isNotNull } from "drizzle-orm";
import { placeOf } from "../place.ts";

/**
 * Records that a seat opened an image message full size, or closed it. Only an image this seat
 * was shown counts; anything else is ignored, since the app only offers it for those.
 */
export async function noteImage(
  db: Database,
  seatId: string,
  messageId: string,
  open: boolean,
): Promise<void> {
  const [shown] = await db
    .select({ id: deliveries.id })
    .from(deliveries)
    .innerJoin(messages, eq(messages.id, deliveries.messageId))
    .where(
      and(
        eq(deliveries.messageId, messageId),
        eq(deliveries.toSeatId, seatId),
        eq(deliveries.kind, "image"),
        isNotNull(deliveries.seq),
      ),
    );
  if (!shown) return;
  const place = await placeOf(db, seatId);
  await recordEvent(db, {
    type: open ? "image.opened" : "image.closed",
    worldId: place.worldId,
    seatId,
    payload: { messageId },
  });
}
