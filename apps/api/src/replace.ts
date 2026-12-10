import { type Cell, completeStages, isComplete, TOLD_KEY } from "@eutropia/core";
import {
  answers,
  events,
  participants,
  recordEvent,
  replacements,
  seats,
  type Transaction,
  worlds,
} from "@eutropia/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { studyOfLaunch } from "./flow/person.ts";

/** Why a world can't be complete any more: a seat ended early, or was moved past its questions. */
export type IncompleteBecause = "dropped" | "left" | "declined" | "moved";

/**
 * Called, with the world's row locked, when one of its seats has ended other than by finishing,
 * or has been moved on past stages. If the study replaces worlds, the world was made in a launch,
 * and it can't be complete any more, a replacement is left for the launch's next new world, in
 * the same cell, and `world.incomplete` is recorded. A world is replaced once: asked again, this
 * changes nothing.
 *
 * "Can't be complete any more" means some seat held by a person hasn't answered a stage its cell
 * requires, and never will: its part has ended, or it's already past that stage. A stage is
 * answered when the seat has an answer stored for it. A world whose seats have answered every
 * required stage is never replaced, whoever leaves afterwards. This is only asked when a seat
 * ends early or is moved, so a world whose people all finish is never replaced here.
 */
export async function noteIncomplete(
  tx: Transaction,
  worldId: string,
  because: IncompleteBecause,
): Promise<void> {
  const [world] = await tx
    .select({ launchId: worlds.launchId, cellKey: worlds.cellKey, cell: worlds.cell })
    .from(worlds)
    .where(eq(worlds.id, worldId));
  // A world made for testing, with no launch, has no place to be taken.
  if (!world?.launchId) return;
  const study = await studyOfLaunch(tx, world.launchId);
  const cell: Cell = { key: world.cellKey, levels: world.cell };
  const required = completeStages(study, cell);
  if (required === null) return;

  // A world where an AI stands in for a missing person was never part of the list, and never
  // takes a replacement, so it makes none either.
  const [fallback] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.worldId, worldId),
        eq(events.type, "agent.joined"),
        sql`${events.payload}->>'reason' = 'fallback'`,
      ),
    )
    .limit(1);
  if (fallback) return;

  // The seats people hold. An AI or a scripted member answers no questions, so isn't waited for.
  const held = await tx
    .select({ key: seats.key, stageKey: seats.stageKey, ending: participants.ending })
    .from(seats)
    .innerJoin(participants, eq(participants.seatId, seats.id))
    .where(
      and(eq(seats.worldId, worldId), isNull(participants.agent), eq(participants.scripted, false)),
    );
  const given =
    required.length === 0
      ? []
      : await tx
          .selectDistinct({ key: seats.key, stageKey: answers.stageKey })
          .from(answers)
          .innerJoin(seats, eq(seats.id, answers.seatId))
          .where(and(eq(seats.worldId, worldId), inArray(answers.stageKey, required)));
  const answered = new Map<string, Set<string>>();
  for (const row of given) {
    answered.set(row.key, (answered.get(row.key) ?? new Set()).add(row.stageKey));
  }
  const seatKeys = held.map((seat) => seat.key);
  if (isComplete(answered, required, seatKeys)) return;

  const order = study.flow.filter((stage) => stage.step !== "lobby").map((stage) => stage.key);
  const indexOf = (stageKey: string | null) =>
    stageKey === null || stageKey === TOLD_KEY ? -1 : order.indexOf(stageKey);
  const impossible = held.some((seat) => {
    const missing = required.filter((stage) => !answered.get(seat.key)?.has(stage));
    if (missing.length === 0) return false;
    if (seat.ending !== null) return true;
    // Still taking part: it can answer a stage it's on or hasn't reached, never one it's past.
    const at = indexOf(seat.stageKey);
    return missing.some((stage) => at > order.indexOf(stage));
  });
  if (!impossible) return;

  // This insert takes a key share on the launch's row while the world's lock is held. Why that is
  // safe, and the lock order every path follows, is in ADR 29 ("Lock order").
  const [made] = await tx
    .insert(replacements)
    .values({
      launchId: world.launchId,
      replacedWorldId: worldId,
      cellKey: cell.key,
      cell: cell.levels,
    })
    .onConflictDoNothing({ target: replacements.replacedWorldId })
    .returning({ id: replacements.id });
  if (!made) return;
  await recordEvent(tx, { type: "world.incomplete", worldId, payload: { worldId, because } });
}

/** A replacement waiting to be taken: the world it replaces, and that world's cell. */
export interface Waiting {
  id: string;
  replacedWorldId: string;
  cell: Cell;
}

/**
 * The launch's oldest replacement not yet taken, locked, or null. Called by the lobby's
 * world-making, which holds the launch's lock; `skip locked` is there so nothing could ever wait
 * on a replacement another transaction is taking.
 */
export async function oldestWaiting(tx: Transaction, launchId: string): Promise<Waiting | null> {
  const [row] = await tx.execute<{
    id: string;
    replaced_world_id: string;
    cell_key: string;
    cell: Record<string, string>;
  }>(sql`
    select id, replaced_world_id, cell_key, cell from replacements
    where launch_id = ${launchId} and taken_by_world_id is null
    order by made_at, id
    limit 1
    for update skip locked`);
  if (!row) return null;
  return {
    id: row.id,
    replacedWorldId: row.replaced_world_id,
    cell: { key: row.cell_key, levels: row.cell },
  };
}

/** Marks a replacement taken by the world just made in its place, and records it. */
export async function markTaken(tx: Transaction, waiting: Waiting, byWorldId: string) {
  await tx
    .update(replacements)
    .set({ takenByWorldId: byWorldId, takenAt: sql`clock_timestamp()` })
    .where(eq(replacements.id, waiting.id));
  await recordEvent(tx, {
    type: "world.replaced",
    worldId: byWorldId,
    payload: {
      replacedWorldId: waiting.replacedWorldId,
      byWorldId,
      cell: waiting.cell.levels,
    },
  });
}
