import type { CheckResult } from "@eutropia/mediators";
import { and, eq, sql } from "drizzle-orm";
import type { Transaction } from "./client.ts";
import { mediations } from "./schema.ts";

export interface MediationResult {
  status: "applied" | "unchanged" | "rejected" | "late" | "failed" | "over-budget";
  proposed?: string | null;
  checks?: CheckResult[] | null;
  callId?: string | null;
}

/**
 * Settles a spell-check that is still `pending`, with the time from the database. Returns whether
 * it did: false means something else got there first, and the row is left as that left it. The
 * job and the release both use it, so exactly one of them settles a row.
 *
 * It locks one mediations row. Take it after any world and seat locks, never before.
 */
export async function settleMediation(
  tx: Transaction,
  id: string,
  result: MediationResult,
): Promise<boolean> {
  const rows = await tx
    .update(mediations)
    .set({
      status: result.status,
      proposed: result.proposed ?? null,
      checks: result.checks ?? null,
      callId: result.callId ?? null,
      doneAt: sql`clock_timestamp()`,
    })
    .where(and(eq(mediations.id, id), eq(mediations.status, "pending")))
    .returning({ id: mediations.id });
  return rows.length > 0;
}
