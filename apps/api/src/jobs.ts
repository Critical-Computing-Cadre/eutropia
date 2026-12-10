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
 *
 * A copy started by `study simulate` answers with a stand-in model, so it gives `onlyLaunch`, its
 * simulated launch, and takes nothing else. Every other copy leaves simulated launches' jobs
 * alone, even ones that look abandoned (ADR 35).
 */
export async function takeJobs(
  db: Database,
  copyId: string,
  limit = 20,
  onlyLaunch: string | null = null,
): Promise<Job[]> {
  const whose =
    onlyLaunch === null ? sql`coalesce(l.simulated, false) = false` : sql`l.id = ${onlyLaunch}`;
  const taken = await db.execute<{
    id: string;
    kind: JobKind;
    seat_id: string;
    delivery_id: string | null;
    message_id: string | null;
  }>(sql`
    update model_jobs set taken_at = clock_timestamp(), taken_by = ${copyId}
    where id in (
      select j.id from model_jobs j
        join seats s on s.id = j.seat_id
        join worlds w on w.id = s.world_id
        left join launches l on l.id = w.launch_id
      where j.done_at is null and j.due_at <= clock_timestamp()
        and (j.taken_at is null or j.taken_at < clock_timestamp() - ${ABANDONED_AFTER}::interval)
        and ${whose}
      order by j.due_at
      limit ${limit}
      for update of j skip locked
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
