import { type Database, modelJobs, type Transaction } from "@eutropia/db";
import { and, eq, isNull, sql } from "drizzle-orm";

export type JobKind = "suggest" | "agent-reply" | "spell";

export interface Job {
  id: string;
  kind: JobKind;
  seatId: string;
  deliveryId: string | null;
  /** The message a `spell` job is about. */
  messageId: string | null;
}

/** How long a taken job may go unfinished before another copy takes it, as its copy has died. */
const ABANDONED_AFTER = "60 seconds";

/**
 * Adds work for a model. A seat has at most one `suggest` and one `agent-reply` job waiting: a
 * newer one replaces any not yet taken, since only the newest message matters. A `spell` job is
 * never replaced: every message needs its own.
 */
export async function addJob(
  tx: Transaction,
  job: {
    kind: JobKind;
    seatId: string;
    deliveryId?: string | null;
    messageId?: string | null;
    afterMs?: number;
  },
): Promise<void> {
  if (job.kind !== "spell") {
    await tx
      .delete(modelJobs)
      .where(
        and(
          eq(modelJobs.seatId, job.seatId),
          eq(modelJobs.kind, job.kind),
          isNull(modelJobs.takenAt),
        ),
      );
  }
  await tx.insert(modelJobs).values({
    kind: job.kind,
    seatId: job.seatId,
    deliveryId: job.deliveryId ?? null,
    messageId: job.messageId ?? null,
    dueAt: sql`clock_timestamp() + ${`${job.afterMs ?? 0} milliseconds`}::interval`,
  });
}

/**
 * Takes jobs that are due, for this copy. Rows another copy is taking at the same moment are
 * skipped, so no job is done twice.
 */
export async function takeJobs(db: Database, copyId: string, limit = 20): Promise<Job[]> {
  const taken = await db.execute<{
    id: string;
    kind: JobKind;
    seat_id: string;
    delivery_id: string | null;
    message_id: string | null;
  }>(sql`
    update model_jobs set taken_at = clock_timestamp(), taken_by = ${copyId}
    where id in (
      select id from model_jobs
      where done_at is null and due_at <= clock_timestamp()
        and (taken_at is null or taken_at < clock_timestamp() - ${ABANDONED_AFTER}::interval)
      order by due_at
      limit ${limit}
      for update skip locked
    )
    returning id, kind, seat_id, delivery_id, message_id`);
  return taken.map((row) => ({
    id: row.id,
    kind: row.kind,
    seatId: row.seat_id,
    deliveryId: row.delivery_id,
    messageId: row.message_id,
  }));
}

export async function finishJob(db: Database, id: string): Promise<void> {
  await db.update(modelJobs).set({ doneAt: sql`clock_timestamp()` }).where(eq(modelJobs.id, id));
}
