import { desc, eq, sql } from "drizzle-orm";
import type { Database } from "./client.ts";
import { recordEvent } from "./events.ts";
import { launches, participants, reports, seats } from "./schema.ts";

/** The most reports one person can send. A stuck button shouldn't fill the table. */
export const MAX_REPORTS = 10;

/**
 * Keeps a problem someone reported, with where they were when they sent it. The words go in the
 * reports table and nowhere else: the event says only that there was one. Returns null if they
 * have already sent as many as anyone may.
 */
export async function addReport(
  db: Database,
  participantId: string,
  text: string,
): Promise<{ id: string } | null> {
  return db.transaction(async (tx) => {
    // Their own row is locked, so two reports at once are counted one after the other.
    await tx.execute(sql`select id from participants where id = ${participantId} for update`);
    if ((await tx.$count(reports, eq(reports.participantId, participantId))) >= MAX_REPORTS) {
      return null;
    }
    const [made] = await tx.execute<{
      id: string;
      world_id: string | null;
      seat_id: string | null;
    }>(
      sql`
      insert into reports (participant_id, launch_id, world_id, seat_id, stage_key, text)
      select p.id, p.launch_id, s.world_id, s.id, coalesce(s.stage_key, p.stage_key),
        -- Someone who asked to withdraw has their words overwritten, and only once: a report
        -- sent after that keeps that there was one, and no words.
        case when p.withdraw_asked_at is null then ${text} else '' end
      from participants p left join seats s on s.id = p.seat_id
      where p.id = ${participantId}
      returning id, world_id, seat_id`,
    );
    if (!made) throw new Error(`There's no participant ${participantId}.`);
    await recordEvent(tx, {
      type: "problem.reported",
      worldId: made.world_id,
      seatId: made.seat_id,
      participantId,
      payload: { participantId, reportId: made.id },
    });
    return { id: made.id };
  });
}

/** Every problem reported in a study, across its launches, newest first. */
export function listReports(db: Database, studyId: string) {
  return db
    .select({
      at: reports.at,
      externalId: participants.externalId,
      participantId: reports.participantId,
      seat: seats.key,
      stageKey: reports.stageKey,
      text: reports.text,
    })
    .from(reports)
    .innerJoin(launches, eq(launches.id, reports.launchId))
    .innerJoin(participants, eq(participants.id, reports.participantId))
    .leftJoin(seats, eq(seats.id, reports.seatId))
    .where(eq(launches.studyId, studyId))
    .orderBy(desc(reports.at));
}
