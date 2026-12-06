import { eq, sql } from "drizzle-orm";
import type { Database, Transaction } from "./client.ts";
import { recordEvent } from "./events.ts";
import { participants } from "./schema.ts";

/** Who asks, when it's the person themselves on the study's withdraw page. */
export const BY_PARTICIPANT = "participant";

/** A withdrawal that can't be asked for: nobody by that id, an AI, or a session still going. */
export class NotWithdrawable extends Error {}

/**
 * Records that someone asked for everything they wrote to be withdrawn. The words are overwritten
 * by `withdrawSweep`, once any bonus that depends on them has been worked out (decision record
 * 34). Asking again changes nothing. A researcher can ask only once the person's session is over,
 * so nothing they write afterwards is missed and no chat is cut from under their partner.
 * Returns whether this call was the one that asked.
 */
export async function askToWithdraw(
  db: Database | Transaction,
  request: { participantId: string; by: string },
): Promise<boolean> {
  const [person] = await db
    .select({
      ending: participants.ending,
      agent: participants.agent,
      launchId: participants.launchId,
    })
    .from(participants)
    .where(eq(participants.id, request.participantId));
  if (!person || person.agent) throw new NotWithdrawable("There's nobody to withdraw by that id.");
  // Someone who came by a seat's testing link isn't in the study's data, and shares the seat
  // with every other tester: there's nothing of theirs alone to withdraw.
  if (!person.launchId) return false;
  if (request.by !== BY_PARTICIPANT && !person.ending) {
    throw new NotWithdrawable("Their session hasn't ended yet. Withdraw them once it has.");
  }
  const asked = await db
    .update(participants)
    .set({ withdrawAskedAt: sql`clock_timestamp()`, withdrawAskedBy: request.by })
    .where(
      sql`${participants.id} = ${request.participantId} and ${participants.withdrawAskedAt} is null`,
    )
    .returning({ id: participants.id });
  if (asked.length === 0) return false;
  await recordEvent(db, {
    type: "withdrawal.asked",
    participantId: request.participantId,
    payload: { participantId: request.participantId, by: request.by },
  });
  return true;
}
