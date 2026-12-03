import type { Cell } from "./design.ts";
import type { StudyDefinition } from "./study.ts";

/**
 * The questions stages every seat of a world in this cell has to have answered for the world to
 * count, or null when the study doesn't replace worlds. A level's own list wins over the study's;
 * when several factors' levels have one, the later factor wins, as maps do.
 */
export function completeStages(study: StudyDefinition, cell: Cell): string[] | null {
  if (!study.replace) return null;
  let found = study.replace.complete;
  for (const factor of study.design?.factors ?? []) {
    const level = factor.levels.find((candidate) => candidate.key === cell.levels[factor.key]);
    if (level?.complete) found = level.complete;
  }
  return found;
}

/** Whether every seat has answered every required stage. A seat with no record has answered none. */
export function isComplete(
  stagesAnswered: Map<string, Set<string>>,
  required: string[],
  seatKeys: string[],
): boolean {
  return seatKeys.every((seat) => {
    const answered = stagesAnswered.get(seat);
    return required.every((stage) => answered?.has(stage) === true);
  });
}
