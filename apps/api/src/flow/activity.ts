import { type Stage, scriptFor } from "@eutropia/core";
import { activityRuns, type Database, recordEvent, seats, type Transaction } from "@eutropia/db";
import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { announce } from "../hub.ts";
import { type Place, placeOf } from "../place.ts";
import { describeError } from "../report.ts";
import { moveOn } from "./advance.ts";
import { isRound, scoreRound, startRound } from "./rounds.ts";

export type Activity = Extract<Stage, { step: "activity" }>;

/**
 * Called when a seat has just been put on an activity, with the world's row locked.
 *
 * If the activity is running, the seat joins it. If it's over, the seat goes straight on. If it
 * hasn't started, it starts now when the study says the first arrival starts it, or when this
 * seat is the last of the world to arrive. Otherwise the seat waits.
 */
export async function arriveAt(tx: Transaction, place: Place, stage: Activity): Promise<void> {
  const [run] = await tx
    .select({ endedAt: activityRuns.endedAt })
    .from(activityRuns)
    .where(and(eq(activityRuns.worldId, place.worldId), eq(activityRuns.stageKey, stage.key)));
  if (run) {
    if (run.endedAt) await moveOn(tx, place, stage);
    return;
  }

  // A round with a script starts when its person opens the group (`openChat`), not as anyone
  // arrives: until then it waits on the chat list, with no timer.
  if (scriptFor(place.study, place.cell, stage)) return;

  // An AI arriving starts nothing: a chat that starts with the first arrival starts with the
  // first person, who may still be reading that their partner is an AI.
  if (stage.start === "first") {
    const [ai] = await tx.execute<{ id: string }>(sql`
      select id from participants where seat_id = ${place.seatId} and agent is not null`);
    if (ai) return;
  }

  const here = await tx
    .select({ id: seats.id })
    .from(seats)
    .where(and(eq(seats.worldId, place.worldId), eq(seats.stageKey, stage.key)));
  // Nobody waits for a seat whose person's part is over: they aren't coming.
  const [over] = await tx.execute<{ seats: number }>(sql`
    select count(distinct p.seat_id)::int as seats from participants p
    join seats s on s.id = p.seat_id
    where s.world_id = ${place.worldId} and p.launch_id is not null and p.ending is not null
      and (s.stage_key is distinct from ${stage.key})`);
  const expected = place.seats.length - (over?.seats ?? 0);
  if (stage.start === "together" && here.length < expected) return;
  await startRun(tx, place, stage);
}

/**
 * Starts an activity for its world now, with the world's row locked: writes its run, and its
 * end from one reading of the clock, and shows everyone on it the chat at the same moment.
 * Returns when it started.
 */
export async function startRun(tx: Transaction, place: Place, stage: Activity): Promise<Date> {
  const here = await tx
    .select({ id: seats.id })
    .from(seats)
    .where(and(eq(seats.worldId, place.worldId), eq(seats.stageKey, stage.key)));

  // One reading of the clock, so the start and the end are exactly `seconds` apart.
  const [started] = await tx
    .insert(activityRuns)
    .values({
      worldId: place.worldId,
      stageKey: stage.key,
      startedAt: sql`clock_timestamp()`,
      endsAt: null,
    })
    .returning({ id: activityRuns.id, startedAt: activityRuns.startedAt });
  if (!started) throw new Error("The activity's run wasn't saved.");
  const endsAt =
    stage.seconds === null ? null : new Date(started.startedAt.getTime() + stage.seconds * 1000);
  if (endsAt) await tx.update(activityRuns).set({ endsAt }).where(eq(activityRuns.id, started.id));
  // A round writes down its map and its roles as it starts.
  if (isRound(stage)) await startRound(tx, place, stage, started);

  await recordEvent(tx, {
    type: "activity.started",
    worldId: place.worldId,
    payload: { stage: stage.key, endsAt: endsAt?.toISOString() ?? null },
  });
  // Everyone who was waiting is shown the chat, and the clock, at the same moment.
  for (const seat of here) {
    await tx
      .update(seats)
      .set({ flowVersion: sql`${seats.flowVersion} + 1` })
      .where(eq(seats.id, seat.id));
    await announce(tx, { kind: "flow", worldId: place.worldId, seatId: seat.id });
  }
  return started.startedAt;
}

/** Why a run was ended by `closeRun`. A dropout or a report ends runs with `stopChats`. */
export type EndReason = "timer" | "finish";

/**
 * Ends every run under way in a world, with the world's row locked, because someone left it or
 * reported a problem. Each round stopped is scored as it stands, so none is left open. Nobody is
 * moved: the caller decides where the seats go.
 */
export async function stopChats(
  tx: Transaction,
  worldId: string,
  reason: "dropout" | "report",
): Promise<void> {
  const stopped = await tx
    .update(activityRuns)
    .set({ endedAt: sql`clock_timestamp()`, endReason: reason })
    .where(and(eq(activityRuns.worldId, worldId), isNull(activityRuns.endedAt)))
    .returning({ stageKey: activityRuns.stageKey });
  for (const run of stopped) {
    await recordEvent(tx, {
      type: "activity.ended",
      worldId,
      payload: { stage: run.stageKey, reason },
    });
    await scoreRound(tx, { worldId, stageKey: run.stageKey });
  }
}

/**
 * Ends one run, if nobody else has, with the world's row locked: scores it if it's a round, and
 * moves everyone still on its stage to the next. The timer and Finish both end runs here, and
 * whichever comes first is the one recorded. Returns false if the run had already ended.
 */
export async function closeRun(
  tx: Transaction,
  run: { id: string; worldId: string; stageKey: string },
  reason: EndReason,
): Promise<boolean> {
  const [mine] = await tx
    .update(activityRuns)
    .set({ endedAt: sql`clock_timestamp()`, endReason: reason })
    .where(and(eq(activityRuns.id, run.id), isNull(activityRuns.endedAt)))
    .returning({ id: activityRuns.id });
  if (!mine) return false;

  await recordEvent(tx, {
    type: "activity.ended",
    worldId: run.worldId,
    payload: { stage: run.stageKey, reason },
  });
  await scoreRound(tx, run);
  const here = await tx
    .select({ id: seats.id })
    .from(seats)
    .where(and(eq(seats.worldId, run.worldId), eq(seats.stageKey, run.stageKey)));
  for (const seat of here) {
    const place = await placeOf(tx, seat.id);
    const stage = place.study.flow.find((candidate) => candidate.key === run.stageKey);
    if (stage) await moveOn(tx, place, stage);
  }
  return true;
}

/** Ends one run whose time is up, if nobody else has. */
function endRun(
  db: Database,
  run: { id: string; worldId: string; stageKey: string },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    // The same lock every change to a world's flow takes, so nobody arrives halfway through.
    // The world before any of its seats, as everywhere.
    await tx.execute(sql`select id from worlds where id = ${run.worldId} for update`);
    return closeRun(tx, run, "timer");
  });
}

/**
 * Ends every activity whose time is up. Whether anyone is connected makes no difference. Safe to
 * call from several copies at once: each run is ended by one of them. Returns how many it ended.
 */
export async function endDue(db: Database): Promise<number> {
  const due = await db
    .select({
      id: activityRuns.id,
      worldId: activityRuns.worldId,
      stageKey: activityRuns.stageKey,
    })
    .from(activityRuns)
    .where(and(isNull(activityRuns.endedAt), lte(activityRuns.endsAt, sql`clock_timestamp()`)));
  let ended = 0;
  for (const run of due) {
    try {
      if (await endRun(db, run)) ended += 1;
    } catch (error) {
      // One run that can't be ended mustn't keep every other chat open past its time.
      console.error(`Ending an activity failed: ${describeError(error)}`);
    }
  }
  return ended;
}
