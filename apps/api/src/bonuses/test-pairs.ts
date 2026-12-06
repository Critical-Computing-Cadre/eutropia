// Pairs for the bonus tests: a launch of the map-task example, a world in it with a person in each
// seat, their answers to the money split, and their finishing. Shared by ledger.itest.ts and
// pay.itest.ts, so a payment is tested from ledger rows written the real way.
import path from "node:path";
import { cells, type StudyDefinition } from "@eutropia/core";
import {
  answers,
  createWorld,
  type Database,
  importStudy,
  launchStudy,
  participants,
  readDefinition,
} from "@eutropia/db";
import { testTeam } from "@eutropia/db/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { inArray } from "drizzle-orm";

const example = path.resolve(import.meta.dirname, "../../../../studies/examples/map-task");
export const JUDGES = ["judge-1", "judge-2", "judge-3", "judge-4"];

/** Seat a's split in every round is 10 / 40 (a / b); seat b's is 35 / 15 (b / a). */
export const SPLITS: Record<string, { you: number; partner: number }> = {
  a: { you: 10, partner: 40 },
  b: { you: 35, partner: 15 },
};

/** The map-task example, which pays its bonuses from `money` in judge-1 to judge-4. */
async function study(
  options: { noBonuses?: boolean; limitUsd?: number } = {},
): Promise<StudyDefinition> {
  const loaded = await loadStudy(example);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const { bonuses } = loaded.study;
  const checked = parseStudy({
    ...loaded.study,
    name: `bonuses-${crypto.randomUUID()}`,
    bonuses:
      options.noBonuses || !bonuses
        ? undefined
        : { ...bonuses, limitUsd: options.limitUsd ?? bonuses.limitUsd },
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  return checked.study;
}

export interface Launch {
  studyId: string;
  versionId: string;
  launchId: string;
  /** The Prolific study id everyone in this launch came from, letters and digits only. */
  prolificStudyId: string;
}

/** Imports a fresh copy of the example and launches it. */
export async function openLaunch(
  db: Database,
  options: { noBonuses?: boolean; limitUsd?: number; simulated?: boolean } = {},
): Promise<Launch> {
  const version = await importStudy(db, await study(options), await testTeam(db));
  return launchAgain(db, version, options.simulated);
}

/** Launches a study's version, which must have no launch open. */
export async function launchAgain(
  db: Database,
  version: { studyId: string; versionId: string },
  simulated = false,
): Promise<Launch> {
  const launched = await launchStudy(db, { ...version, by: "a test", simulated });
  if (launched.status !== "launched") throw new Error("expected a launch");
  return {
    studyId: version.studyId,
    versionId: version.versionId,
    launchId: launched.launchId,
    prolificStudyId: `study${crypto.randomUUID().replaceAll("-", "")}`,
  };
}

const positions = new Map<string, number>();

/** Prolific's ids for one person. Null leaves one out. */
export interface ProlificIds {
  study?: string | null;
  session?: string | null;
}

/**
 * One world in a launch (a new one unless `launch` is given), in the cell asked for. Each seat is
 * held by a person who came from Prolific, unless `ai` names a seat an AI holds.
 */
export async function makePair(
  db: Database,
  options: {
    noBonuses?: boolean;
    limitUsd?: number;
    simulated?: boolean;
    cell?: string;
    ai?: string;
    launch?: Launch;
    /** Prolific's ids for a seat's person, in place of the launch's study and a fresh session. */
    ids?: Record<string, ProlificIds>;
  } = {},
) {
  const launch = options.launch ?? (await openLaunch(db, options));
  const definition = await readDefinition(db, launch.versionId);
  const cell = cells(definition).find((candidate) => candidate.key === (options.cell ?? "a-1"));
  if (!cell) throw new Error("expected a cell");
  const position = positions.get(launch.launchId) ?? 0;
  positions.set(launch.launchId, position + 1);
  const made = await createWorld(db, launch.versionId, {
    launchId: launch.launchId,
    position,
    cell,
  });
  const seatOf = new Map(made.seats.map((seat) => [seat.key, seat.seatId]));
  const personOf = new Map<string, string>();
  for (const [key, seatId] of seatOf) {
    const ids = options.ids?.[key] ?? {};
    const [row] = await db
      .insert(participants)
      .values({
        launchId: launch.launchId,
        seatId,
        ...(options.ai === key
          ? { agent: "partner" }
          : {
              source: "prolific",
              externalId: `pid${crypto.randomUUID().replaceAll("-", "")}`,
              externalStudyId: ids.study === undefined ? launch.prolificStudyId : ids.study,
              externalSessionId:
                ids.session === undefined
                  ? `session${crypto.randomUUID().replaceAll("-", "")}`
                  : ids.session,
            }),
      })
      .returning({ id: participants.id });
    if (row) personOf.set(key, row.id);
  }
  const seat = (key: string) => {
    const id = seatOf.get(key);
    if (!id) throw new Error(`No seat ${key}.`);
    return id;
  };
  const person = (key: string) => {
    const id = personOf.get(key);
    if (!id) throw new Error(`No one in seat ${key}.`);
    return id;
  };
  return { launch, launchId: launch.launchId, worldId: made.worldId, seat, person };
}

export type Pair = Awaited<ReturnType<typeof makePair>>;

/** Each seat answers `money` in the stages given, with its split. */
export async function answerMoney(
  db: Database,
  p: Pair,
  keys: string[],
  stages: string[] = JUDGES,
  splits: Record<string, { you: number; partner: number }> = SPLITS,
) {
  for (const key of keys) {
    for (const stageKey of stages) {
      await db.insert(answers).values({
        seatId: p.seat(key),
        stageKey,
        questionKey: "money",
        value: splits[key],
      });
    }
  }
}

export async function finishPeople(db: Database, ...ids: string[]) {
  await db
    .update(participants)
    .set({ ending: "finished", endedAt: new Date() })
    .where(inArray(participants.id, ids));
}
