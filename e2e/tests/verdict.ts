import path from "node:path";
import type { Script, StudyDefinition } from "@eutropia/core";
import { createDb, importStudy, launchStudy } from "@eutropia/db";
import { testTeam } from "@eutropia/db/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { test } from "@playwright/test";

/** What the browser tests of the verdict examples share: a shrunk, pinned launch of one. */
/** The test database, for one spec file, closed after its tests. */
export function testDatabase() {
  const database = createDb(process.env.E2E_DATABASE_URL ?? "");
  test.afterAll(async () => {
    await database.close();
  });
  return database;
}

/**
 * Every time in the scripts, and each round, shrunk by this much, so a five-round session takes
 * about a minute and a half. A 90-second round is 14 seconds, and a 45-second window 7.
 */
export const SHRINK = 0.15;
export const ROUND_SECONDS = 14;

export function shrunk(script: Script): Script {
  return {
    ...script,
    lines: script.lines.map((line) => ({
      ...line,
      at: Math.round(line.at * SHRINK * 10) / 10,
      ...(line.window && {
        window: { ...line.window, seconds: Math.ceil(line.window.seconds * SHRINK) },
      }),
    })),
  };
}

/** The example, shrunk, with its cell pinned, and any other change made to it, launched. */
export async function launched(
  database: ReturnType<typeof createDb>,
  folder: string,
  cell: { row: string; source: string },
  change: (study: StudyDefinition) => StudyDefinition = (study) => study,
) {
  const loaded = await loadStudy(
    path.resolve(import.meta.dirname, "../../studies/examples", folder),
  );
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const study = change(loaded.study);
  const design = study.design;
  if (!design) throw new Error("expected a design");
  const checked = parseStudy({
    ...study,
    name: `${folder}-${crypto.randomUUID()}`,
    scripts: Object.fromEntries(
      Object.entries(study.scripts ?? {}).map(([name, script]) => [name, shrunk(script)]),
    ),
    // The row is pinned, with its scripts named for the pinned source, and the source factor goes.
    // A factor needs two levels, so the row is kept with a copy under another key.
    design: {
      ...design,
      factors: design.factors
        .filter((factor) => factor.key === "row")
        .map((factor) => {
          const kept = factor.levels
            .filter((level) => level.key === cell.row)
            .map((level) => ({
              ...level,
              rounds: Object.fromEntries(
                Object.entries(level.rounds).map(([round, given]) => [
                  round,
                  { ...given, script: given.script?.replace("{source}", cell.source) },
                ]),
              ),
            }));
          return {
            ...factor,
            levels: [...kept, ...kept.map((level) => ({ ...level, key: `${level.key}-copy` }))],
          };
        }),
    },
    flow: study.flow.map((stage) =>
      stage.step === "activity" ? { ...stage, seconds: ROUND_SECONDS } : stage,
    ),
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(
    database.db,
    checked.study,
    await testTeam(database.db),
    loaded.media,
  );
  const launch = await launchStudy(database.db, { ...version, by: "a browser test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  return { study: checked.study, studyId: version.studyId, code: launch.code };
}

/** The script a round of this cell plays: its level's, or the stage's own. */
export function scriptOf(
  study: StudyDefinition,
  cell: Record<string, string>,
  round: number,
): Script {
  const stage = study.flow.find((candidate) => candidate.key === `round-${round}`);
  let template = stage?.step === "activity" ? (stage.script ?? null) : null;
  for (const factor of study.design?.factors ?? []) {
    const level = factor.levels.find((candidate) => candidate.key === cell[factor.key]);
    template = level?.rounds[String(round)]?.script ?? template;
  }
  const key = (template ?? "").replace(/\{(\w+)\}/g, (_, factor: string) => cell[factor] ?? "");
  const script = study.scripts?.[key];
  if (!script) throw new Error(`no script ${key}`);
  return script;
}
