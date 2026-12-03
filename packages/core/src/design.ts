import type { MapSet } from "@eutropia/tasks";
import { blockedArm } from "./assignment.ts";
import { createRandom, pickFrom } from "./random.ts";
import type { Stage, StudyDefinition } from "./study.ts";

/** One combination of levels: what a world is given. `levels` maps each factor to its level. */
export interface Cell {
  key: string;
  levels: Record<string, string>;
}

/** The cell of every world of a study that has no design. */
const ALL: Cell = { key: "all", levels: {} };

/**
 * Every cell of a study's design, in the order the file gives them, with the first factor
 * changing slowest. A cell's key is its level keys joined by dots.
 */
export function cells(study: StudyDefinition): Cell[] {
  if (!study.design) return [ALL];
  let made: Cell[] = [{ key: "", levels: {} }];
  for (const factor of study.design.factors) {
    made = made.flatMap((cell) =>
      factor.levels.map((level) => ({
        key: cell.key === "" ? level.key : `${cell.key}.${level.key}`,
        levels: { ...cell.levels, [factor.key]: level.key },
      })),
    );
  }
  return made;
}

/**
 * The cell of the world at a position in a launch, counting from 0. The same seed and position
 * always give the same cell, so the whole sequence can be worked out again from the launch.
 */
export function cellAt(study: StudyDefinition, seed: number, position: number): Cell {
  if (!Number.isInteger(position) || position < 0) {
    throw new Error(`A position is a whole number from 0 up, not ${position}.`);
  }
  const all = cells(study);
  const fill = study.design?.fill ?? { kind: "random" as const };

  let key: string;
  if (fill.kind === "blocks") {
    const arms = all.map((cell) => ({ key: cell.key, weight: 1 }));
    key = blockedArm(arms, fill.size, seed, position).arm;
  } else {
    // A generator of its own for each position, so no earlier position has to be worked out
    // first. The multiplier spreads neighbouring positions far apart before they're mixed.
    key = pickFrom(all, createRandom(seed + Math.imul(position + 1, 0x9e3779b1))).key;
  }
  const cell = all.find((candidate) => candidate.key === key);
  if (!cell) throw new Error(`The design has no cell called ${key}.`);
  return cell;
}

/**
 * The set of a round's task that a world in this cell is given. A level that gives the round a
 * map decides it; when several factors do, the later one wins, as features do. Otherwise it's the
 * stage's own, as the practice round has.
 */
export function mapFor(study: StudyDefinition, cell: Cell, stage: Stage): string {
  if (stage.step !== "activity" || !stage.round) {
    throw new Error(`The stage ${stage.key} isn't a round.`);
  }
  let map = stage.map;
  for (const factor of study.design?.factors ?? []) {
    const level = factor.levels.find((candidate) => candidate.key === cell.levels[factor.key]);
    const given = level?.rounds[String(stage.round.number)]?.map;
    if (given !== undefined) map = given;
  }
  if (map === undefined) throw new Error(`The cell ${cell.key} has no map for ${stage.key}.`);
  return map;
}

/**
 * What a round's task shows, for a world in this cell: the map set `mapFor` gives it. Null outside
 * a round of a map task. The spell-check protects the landmarks on it.
 */
export function taskContentFor(study: StudyDefinition, cell: Cell, stage: Stage): MapSet | null {
  if (stage.step !== "activity" || !stage.round || stage.task === undefined) return null;
  const task = study.tasks[stage.task];
  if (task?.kind !== "map") return null;
  return task.sets[mapFor(study, cell, stage)] ?? null;
}
