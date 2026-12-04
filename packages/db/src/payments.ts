import { type PaymentStatus, PROBLEM_MAX } from "@eutropia/core";
import { eq, sql } from "drizzle-orm";
import type { Database } from "./client.ts";
import { recordEvent } from "./events.ts";
import { ledger, payments } from "./schema.ts";

/**
 * Settles an `uncertain` payment by hand, once a person has looked on Prolific (ADR 31).
 *
 * - `paid`: Prolific paid it. It becomes `paid`, and its ledger rows stay with it.
 * - `not-paid`: Prolific didn't. It becomes `failed`, and its ledger rows are let go, so the payer
 *   sets the world's bonus up again on a later try. Said wrongly, this pays the bonus twice.
 *
 * Any other payment is refused, with nothing changed: only an uncertain one waits for a person.
 * The payment's row is locked first, so a settling can't cross another one, or the payer's sweep.
 * Shared by the command line and anything the API adds later.
 */
export async function settlePayment(
  db: Database,
  paymentId: string,
  as: "paid" | "not-paid",
  by: string,
): Promise<typeof payments.$inferSelect> {
  return db.transaction(async (tx) => {
    const [payment] = await tx
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId))
      .for("update");
    if (!payment) throw new Error(`There's no payment ${paymentId}.`);
    if (payment.status !== "uncertain") {
      throw new Error(
        `Payment ${paymentId} is ${payment.status}. Only an uncertain payment can be settled.`,
      );
    }
    const [settled] = await tx
      .update(payments)
      .set(
        as === "paid"
          ? { status: "paid", paidAt: sql`clock_timestamp()`, settledBy: by }
          : { status: "failed", failedAt: sql`clock_timestamp()`, settledBy: by },
      )
      .where(eq(payments.id, paymentId))
      .returning();
    if (!settled) throw new Error(`Payment ${paymentId} wasn't settled.`);
    if (as === "not-paid") {
      await tx.update(ledger).set({ paymentId: null }).where(eq(ledger.paymentId, paymentId));
    }
    await recordEvent(tx, {
      type: "payment.settled",
      worldId: settled.worldId,
      payload: {
        paymentId: settled.id,
        worldId: settled.worldId,
        status: settled.status as PaymentStatus,
        amountCents: settled.amountCents,
        ...(settled.totalCents === null ? {} : { totalCents: settled.totalCents }),
        ...(settled.problem === null ? {} : { problem: settled.problem.slice(0, PROBLEM_MAX) }),
        by,
        as,
      },
    });
    return settled;
  });
}
