import { articleViews, type Database, forwards, recordEvent } from "@eutropia/db";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { featuresAt } from "./place.ts";
import { NotAllowed, roundMessage } from "./round-message.ts";
import { linksOf } from "./scripts.ts";

/**
 * The forward sheet opened or closed without sending, for a message of the seat's round, with
 * forwarding on. Recorded as an event, with no words.
 */
export async function noteForwardSheet(
  db: Database,
  seatId: string,
  input: { stage: string; messageId: string; open: boolean },
): Promise<void> {
  const { place, stage } = await roundMessage(db, seatId, input.stage, input.messageId);
  if (!featuresAt(place, place.key, stage).forward) throw new NotAllowed();
  await recordEvent(db, {
    type: input.open ? "forward.opened" : "forward.cancelled",
    worldId: place.worldId,
    seatId,
    payload: { stage: input.stage, messageId: input.messageId },
  });
}

/**
 * Forwards a message to some of the study's made-up chats: a row, and a `forward.sent` event.
 * Nothing is sent anywhere. A chat the study doesn't have is refused (`NotAllowed`). The same
 * client id again keeps nothing more, and isn't refused.
 */
export async function forwardMessage(
  db: Database,
  seatId: string,
  input: { stage: string; messageId: string; clientId: string; chats: string[] },
): Promise<void> {
  const { place, stage } = await roundMessage(db, seatId, input.stage, input.messageId);
  if (!featuresAt(place, place.key, stage).forward) throw new NotAllowed();
  const known = (place.study.chats ?? []).map((chat) => chat.key);
  const picked = known.filter((key) => input.chats.includes(key));
  if (picked.length !== new Set(input.chats).size) throw new NotAllowed();
  await db.transaction(async (tx) => {
    // The same forward again, from a double tap or a resend, is kept once.
    const [kept] = await tx
      .insert(forwards)
      .values({ messageId: input.messageId, seatId, clientId: input.clientId, chats: picked })
      .onConflictDoNothing()
      .returning({ id: forwards.id });
    if (!kept) return;
    await recordEvent(tx, {
      type: "forward.sent",
      worldId: place.worldId,
      seatId,
      payload: { stage: input.stage, messageId: input.messageId, chats: picked },
    });
  });
}

/**
 * A card's article page opened: a row, timed by the server. Only a card message's, in a round
 * whose cards open their article (`NotAllowed` otherwise).
 */
export async function openArticle(
  db: Database,
  seatId: string,
  input: { stage: string; messageId: string },
): Promise<void> {
  const { place, card } = await roundMessage(db, seatId, input.stage, input.messageId);
  if (card === null || linksOf(place) !== "article") throw new NotAllowed();
  await db.insert(articleViews).values({ messageId: input.messageId, seatId, card });
}

/**
 * The article page closed: its latest open row is closed by the server's clock, with how far
 * down it was read, which is from 0 to 1 whatever the app says.
 */
export async function closeArticle(
  db: Database,
  seatId: string,
  input: { stage: string; messageId: string; furthest: number },
): Promise<void> {
  const furthest = Number.isFinite(input.furthest) ? Math.min(1, Math.max(0, input.furthest)) : 0;
  const [open] = await db
    .select({ id: articleViews.id })
    .from(articleViews)
    .where(
      and(
        eq(articleViews.seatId, seatId),
        eq(articleViews.messageId, input.messageId),
        isNull(articleViews.closedAt),
      ),
    )
    .orderBy(desc(articleViews.openedAt))
    .limit(1);
  if (!open) return;
  await db
    .update(articleViews)
    .set({ closedAt: sql`clock_timestamp()`, furthest })
    .where(eq(articleViews.id, open.id));
}
