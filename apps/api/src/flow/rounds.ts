import { type FlowView, mapFor, roleOf, type Stage, stateFor } from "@eutropia/core";
import {
  activityRuns,
  type Database,
  recordEvent,
  rounds,
  seats,
  strokes,
  type Transaction,
  worlds,
} from "@eutropia/db";
import {
  finalPath,
  type MapSet,
  type MapView,
  type Point,
  type Stroke,
  scoreMap,
} from "@eutropia/tasks";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { type Place, placeOf } from "../place.ts";
import { closeRun } from "./activity.ts";
import { inWorld, Refused } from "./advance.ts";

/** A seat draws at most this many strokes in one round. Undo and clear count. */
export const MAX_STROKES_PER_ROUND = 500;

/** A seat's lines in one round have at most this many points in all, so a reconnect's frame stays small. */
export const MAX_POINTS_PER_ROUND = 20_000;

type Activity = Extract<Stage, { step: "activity" }>;
/** An activity written out from a rounds stage. */
export type RoundStage = Activity & { round: NonNullable<Activity["round"]> };

export function isRound(stage: Stage | null | undefined): stage is RoundStage {
  return stage?.step === "activity" && stage.round !== undefined;
}

/** What a round's row says about it while it runs: its map set, and each seat's role. */
export interface RoundNow {
  map: string;
  /** The seat's key to its role's key. */
  roles: Record<string, string>;
}

type Db = Database | Transaction;

/** The round's row in a world, once its run has started. */
export async function roundOf(db: Db, worldId: string, stageKey: string): Promise<RoundNow | null> {
  const [found] = await db
    .select({ map: rounds.map, roles: rounds.roles })
    .from(rounds)
    .where(and(eq(rounds.worldId, worldId), eq(rounds.stageKey, stageKey)));
  return found ?? null;
}

/**
 * Called when a round's run has just started, with the world's row locked. Writes down the map
 * set and channel state the world's cell gives it and the role each seat holds, so none is worked
 * out again.
 */
export async function startRound(
  tx: Transaction,
  place: Place,
  stage: RoundStage,
  run: { startedAt: Date },
): Promise<void> {
  const [world] = await tx
    .select({ cellKey: worlds.cellKey, cell: worlds.cell, firstSeat: worlds.firstSeat })
    .from(worlds)
    .where(eq(worlds.id, place.worldId));
  if (!world) throw new Error(`There's no world ${place.worldId}.`);
  const cell = { key: world.cellKey, levels: world.cell };
  // A round without a task is a chat that ends by its timer: it has no map set.
  const map = stage.task === undefined ? "" : mapFor(place.study, cell, stage);
  const roles: Record<string, string> = {};
  const { firstSeat } = world;
  if (firstSeat) {
    for (const seat of place.seats) {
      const role = roleOf(place.study, seat.key, firstSeat, stage.round.number);
      if (role) roles[seat.key] = role;
    }
  }
  await tx
    .insert(rounds)
    .values({
      worldId: place.worldId,
      stageKey: stage.key,
      number: stage.round.number,
      practice: stage.round.practice,
      map,
      roles,
      // Null on a channel without states.
      state: stateFor(place.study, cell, stage),
      startedAt: run.startedAt,
    })
    .onConflictDoNothing();
}

/** One role's view of a map set. Sets have a giver's and a follower's. */
function viewOfSet(set: MapSet, role: string): MapView | null {
  if (role === "giver") return set.giver;
  if (role === "follower") return set.follower;
  return null;
}

/** Whether a seat can draw, and end the round: it holds the role the study names for that. */
const drawsIn = (stage: RoundStage, round: RoundNow, seatKey: string) =>
  stage.finish !== undefined && round.roles[seatKey] === stage.finish;

/** The parts of an activity's view that come from its round. All null outside rounds. */
export function roundParts(
  place: Place,
  stage: Activity,
  round: RoundNow | null,
): Pick<Extract<FlowView, { kind: "activity" }>, "round" | "role" | "task"> {
  if (!isRound(stage) || !round) return { round: stage.round ?? null, role: null, task: null };
  const role = round.roles[place.key] ?? null;
  const set = stage.task ? place.study.tasks[stage.task]?.sets[round.map] : undefined;
  const map = set && role ? viewOfSet(set, role) : null;
  const draws = drawsIn(stage, round, place.key);
  return {
    round: stage.round,
    role,
    task: map ? { kind: "map", map, canDraw: draws, canFinish: draws } : null,
  };
}

/** The round with this number, among the rounds that aren't practice. */
export function roundNumbered(flow: Stage[], number: number): RoundStage | null {
  return (
    flow.find(
      (stage): stage is RoundStage =>
        isRound(stage) && !stage.round.practice && stage.round.number === number,
    ) ?? null
  );
}

/**
 * The main round a stage comes after, when it was written out from a rounds stage's `after`:
 * `judge-2` comes after `round-2`, and so does `score-2`. A frozen flow no longer says where a
 * stage came from, so it's worked out from how `placeRounds` in core writes `after` stages out:
 * each main round is followed by a copy of every one of them, its key given the round's number.
 * So a stage `<base>-N` comes after round N if round N is the nearest activity before it, and
 * every main round M of the same rounds is followed, before the next activity, by `<base>-M`. A
 * `before` stage keeps its key as written, so it isn't counted even when its key ends in a
 * number, unless a stage with that key and every other round's number follows each round too.
 * Null for any other stage.
 */
export function roundAfter(flow: Stage[], stageKey: string): RoundStage | null {
  const at = flow.findIndex((stage) => stage.key === stageKey);
  if (at < 0) return null;
  const last = flow.slice(0, at).findLast((stage) => stage.step === "activity");
  if (!isRound(last) || last.round.practice) return null;
  const suffix = `-${last.round.number}`;
  if (!stageKey.endsWith(suffix)) return null;
  const base = stageKey.slice(0, -suffix.length);
  // The rounds stage's own key: its activities are `<key>-<number>`.
  const group = last.key.slice(0, -suffix.length);
  const followed = flow.every((stage, index) => {
    if (!isRound(stage) || stage.round.practice || stage.key !== `${group}-${stage.round.number}`) {
      return true;
    }
    const next = flow.findIndex((later, i) => i > index && later.step === "activity");
    const after = flow.slice(index + 1, next < 0 ? flow.length : next);
    return after.some((candidate) => candidate.key === `${base}-${stage.round.number}`);
  });
  return followed ? last : null;
}

/** How a round went, for its score stage. Null if it hasn't been scored. */
export async function scoreOf(
  db: Db,
  worldId: string,
  stageKey: string,
): Promise<{ reached: boolean; deviationPct: number | null } | null> {
  const [found] = await db
    .select({ reached: rounds.reached, deviationPct: rounds.deviationPct })
    .from(rounds)
    .where(and(eq(rounds.worldId, worldId), eq(rounds.stageKey, stageKey)));
  if (!found || found.reached === null) return null;
  return { reached: found.reached, deviationPct: found.deviationPct };
}

/** A stored stroke as it was drawn. Only a line has points. */
const asStroke = (row: { kind: string; points: Point[] }): Stroke =>
  row.kind === "line"
    ? { kind: "line", points: row.points }
    : { kind: row.kind as "undo" | "clear" };

/** Everything a seat has drawn in a round, in the order it was drawn. */
export async function strokesOf(db: Db, seatId: string, stageKey: string): Promise<Stroke[]> {
  const rows = await db
    .select({ kind: strokes.kind, points: strokes.points })
    .from(strokes)
    .where(and(eq(strokes.seatId, seatId), eq(strokes.stageKey, stageKey)))
    .orderBy(asc(strokes.id));
  return rows.map(asStroke);
}

/**
 * Scores a round whose run has just ended, whichever way it ended, with the world's row locked:
 * the drawing seat's final path against the giver's view of the map. Copies the run's end onto
 * the round's row. Does nothing for an activity that isn't a round, or a round already scored.
 */
export async function scoreRound(
  tx: Transaction,
  run: { worldId: string; stageKey: string },
): Promise<void> {
  const [open] = await tx
    .select({ id: rounds.id, map: rounds.map, roles: rounds.roles })
    .from(rounds)
    .where(
      and(
        eq(rounds.worldId, run.worldId),
        eq(rounds.stageKey, run.stageKey),
        isNull(rounds.endedAt),
      ),
    );
  if (!open) return;
  const [ended] = await tx
    .select({ endedAt: activityRuns.endedAt, endReason: activityRuns.endReason })
    .from(activityRuns)
    .where(and(eq(activityRuns.worldId, run.worldId), eq(activityRuns.stageKey, run.stageKey)));
  if (!ended?.endedAt) throw new Error(`The round ${run.stageKey} was scored before it ended.`);

  const inWorldSeats = await tx
    .select({ id: seats.id, key: seats.key })
    .from(seats)
    .where(eq(seats.worldId, run.worldId));
  const [any] = inWorldSeats;
  if (!any) throw new Error(`The world ${run.worldId} has no seats.`);
  const { study } = await placeOf(tx, any.id);
  const stage = study.flow.find((candidate) => candidate.key === run.stageKey);
  if (!isRound(stage)) return;

  const drawer = inWorldSeats.find((seat) => drawsIn(stage, open, seat.key));
  const path = drawer ? finalPath(await strokesOf(tx, drawer.id, stage.key)) : [];
  const set = stage.task ? study.tasks[stage.task]?.sets[open.map] : undefined;
  const score = set ? scoreMap(path, set.giver) : { reached: false, deviationPct: null };

  await tx
    .update(rounds)
    .set({
      endedAt: ended.endedAt,
      endReason: ended.endReason,
      reached: score.reached,
      deviationPct: score.deviationPct,
    })
    .where(eq(rounds.id, open.id));
  await recordEvent(tx, {
    type: "round.scored",
    worldId: run.worldId,
    payload: { stage: stage.key, reached: score.reached, deviationPct: score.deviationPct },
  });
}

/** The run of a round, if it's open now: not ended, and not past its time. */
async function openRun(tx: Transaction, worldId: string, stageKey: string) {
  const [run] = await tx
    .select({ id: activityRuns.id })
    .from(activityRuns)
    .where(
      and(
        eq(activityRuns.worldId, worldId),
        eq(activityRuns.stageKey, stageKey),
        isNull(activityRuns.endedAt),
        sql`(${activityRuns.endsAt} is null or ${activityRuns.endsAt} > clock_timestamp())`,
      ),
    );
  return run ?? null;
}

/**
 * Finish: ends a round early, for everyone in it, through the same path as the timer. Refused
 * unless the seat is in that round while it's open and holds the role that can finish it. A
 * second press finds the round over, and is refused like any other.
 */
export async function finishRound(
  db: Database,
  seatId: string,
  stageKey: string,
  who?: string,
): Promise<void> {
  await inWorld(
    db,
    seatId,
    async (tx, place, stage) => {
      if (!isRound(stage) || stage.key !== stageKey) throw new Refused("Not in that round.");
      const run = await openRun(tx, place.worldId, stage.key);
      const round = await roundOf(tx, place.worldId, stage.key);
      if (!run || !round) throw new Refused("The round isn't open.");
      if (!drawsIn(stage, round, place.key)) throw new Refused("This seat can't finish the round.");
      await closeRun(tx, { id: run.id, worldId: place.worldId, stageKey: stage.key }, "finish");
    },
    who,
  );
}

/**
 * Keeps one stroke of a seat's drawing. Refused unless the seat is in that round while it's
 * open, holds the role that draws, and has drawn fewer than the limit. A stroke sent again with
 * the same client id is kept once, and isn't refused.
 */
export async function saveStroke(
  db: Database,
  seatId: string,
  stageKey: string,
  clientId: string,
  stroke: Stroke,
  who?: string,
): Promise<void> {
  await inWorld(
    db,
    seatId,
    async (tx, place, stage) => {
      const [kept] = await tx
        .select({ seatId: strokes.seatId })
        .from(strokes)
        .where(eq(strokes.clientId, clientId));
      if (kept) {
        if (kept.seatId === seatId) return;
        throw new Refused("Another seat's stroke has that client id.");
      }
      if (!isRound(stage) || stage.key !== stageKey) throw new Refused("Not in that round.");
      const run = await openRun(tx, place.worldId, stage.key);
      const round = await roundOf(tx, place.worldId, stage.key);
      if (!run || !round) throw new Refused("The round isn't open.");
      if (!drawsIn(stage, round, place.key)) throw new Refused("This seat can't draw.");
      const drawn = await tx.$count(
        strokes,
        and(eq(strokes.seatId, seatId), eq(strokes.stageKey, stage.key)),
      );
      if (drawn >= MAX_STROKES_PER_ROUND)
        throw new Refused("That's all the strokes a round takes.");
      if (stroke.kind === "line") {
        const [total] = await tx
          .select({
            points: sql<number>`coalesce(sum(jsonb_array_length(${strokes.points})), 0)::int`,
          })
          .from(strokes)
          .where(and(eq(strokes.seatId, seatId), eq(strokes.stageKey, stage.key)));
        if ((total?.points ?? 0) + stroke.points.length > MAX_POINTS_PER_ROUND)
          throw new Refused("That's all the drawing a round takes.");
      }

      await tx.insert(strokes).values({
        worldId: place.worldId,
        seatId,
        stageKey: stage.key,
        clientId,
        kind: stroke.kind,
        points: stroke.kind === "line" ? stroke.points : [],
      });
      // What kind of stroke, and nothing of where it went.
      await recordEvent(tx, {
        type: "stroke.saved",
        worldId: place.worldId,
        seatId,
        payload: { stage: stage.key, kind: stroke.kind },
      });
    },
    who,
  );
}
