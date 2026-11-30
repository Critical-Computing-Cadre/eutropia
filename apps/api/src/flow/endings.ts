import type { Ending } from "@eutropia/core";
import { participants, recordEvent, type Transaction } from "@eutropia/db";
import { and, eq, isNull, sql } from "drizzle-orm";

/**
 * Ends someone's part in the study, in a named way. An ending is written once: asked again, for
 * the same ending or another, this changes nothing and says so by returning false.
 */
export async function endSession(
  tx: Transaction,
  participantId: string,
  ending: Ending,
): Promise<boolean> {
  const [ended] = await tx
    .update(participants)
    // Someone whose part is over isn't waiting to be matched any more.
    .set({ ending, endedAt: sql`clock_timestamp()`, waitingSince: null })
    .where(and(eq(participants.id, participantId), isNull(participants.ending)))
    .returning({ seatId: participants.seatId });
  if (!ended) return false;
  const [seat] = ended.seatId
    ? await tx.execute<{ world_id: string }>(
        sql`select world_id from seats where id = ${ended.seatId}`,
      )
    : [];
  await recordEvent(tx, {
    type: "session.ended",
    participantId,
    ...(seat && ended.seatId ? { worldId: seat.world_id, seatId: ended.seatId } : {}),
    payload: { participantId, ending },
  });
  return true;
}

/** Whether someone's part in the study is over. */
export async function hasEnded(tx: Transaction, participantId: string): Promise<boolean> {
  const [found] = await tx
    .select({ ending: participants.ending })
    .from(participants)
    .where(eq(participants.id, participantId));
  return found?.ending != null;
}
