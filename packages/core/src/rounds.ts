import type { FlowStage, RoundsStage, Stage, StudyDefinition } from "./study.ts";

/** A stage of the written-out flow, with where it came from in the study file. */
export interface PlacedStage {
  stage: Stage;
  path: (string | number)[];
}

/**
 * Writes one rounds stage out as the stages it stands for: the practice round, if there is one,
 * then for each round its `before` stages, the round, and its `after` stages, their keys given
 * the round's number.
 */
function placeRounds(rounds: RoundsStage, path: (string | number)[]): PlacedStage[] {
  const activity = (
    number: number,
    practice: boolean,
    map: string | undefined,
    script?: string,
  ): Stage => ({
    key: `${rounds.key}-${number}`,
    step: "activity",
    channel: rounds.channel,
    seconds: rounds.seconds,
    start: rounds.start,
    round: { number, practice, of: rounds.count },
    ...(rounds.task !== undefined && { task: rounds.task }),
    ...(map !== undefined && { map }),
    ...(script !== undefined && { script }),
    ...(rounds.finish !== undefined && { finish: rounds.finish }),
  });

  const placed: PlacedStage[] = [];
  if (rounds.practice) {
    placed.push({
      stage: activity(0, true, rounds.practice.map, rounds.practice.script),
      path,
    });
  }
  for (let number = 1; number <= rounds.count; number++) {
    const round = String(number);
    (rounds.before[round] ?? []).forEach((stage, at) => {
      placed.push({ stage, path: [...path, "before", round, at] });
    });
    // A main round's map depends on the cell. See `mapFor`.
    placed.push({ stage: activity(number, false, undefined, rounds.script), path });
    rounds.after.forEach((stage, at) => {
      const key = `${stage.key}-${number}`;
      // A score stage scores the round it follows.
      const keyed: Stage =
        stage.step === "score" ? { ...stage, key, round: number } : { ...stage, key };
      placed.push({ stage: keyed, path: [...path, "after", at] });
    });
  }
  return placed;
}

/** The flow with its rounds written out, each stage with its place in the study file. */
export function placeStages(flow: FlowStage[]): PlacedStage[] {
  return flow.flatMap((stage, at) =>
    stage.step === "rounds" ? placeRounds(stage, ["flow", at]) : [{ stage, path: ["flow", at] }],
  );
}

/**
 * The flow with each rounds stage written out as its stages. A flow that has none, such as one
 * already written out, comes back as it is.
 */
export function expandRounds(flow: FlowStage[]): Stage[] {
  return placeStages(flow).map(({ stage }) => stage);
}

/**
 * The role a seat holds in a round. Roles move one place each round: the world's first seat holds
 * the first role in round 0, the next seat the next role, and so on. Null for a study without
 * roles.
 */
export function roleOf(
  study: StudyDefinition,
  seatKey: string,
  firstSeatKey: string,
  roundNumber: number,
): string | null {
  if (study.roles.length === 0) return null;
  const seat = study.seats.findIndex((candidate) => candidate.key === seatKey);
  const first = study.seats.findIndex((candidate) => candidate.key === firstSeatKey);
  if (seat < 0 || first < 0) {
    throw new Error(`The study ${study.name} has no seat ${seat < 0 ? seatKey : firstSeatKey}.`);
  }
  const fromFirst = (seat - first + study.seats.length) % study.seats.length;
  return study.roles[(fromFirst + roundNumber) % study.roles.length] ?? null;
}
