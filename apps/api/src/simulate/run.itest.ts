import { randomUUID } from "node:crypto";
import path from "node:path";
import { importStudy, launches, launchStudy, stopLaunch } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { spentUsd } from "@eutropia/models";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { reportText, SimulationRefused, simulate } from "./run.ts";

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

/** The map task, with a short message delay and rounds short enough for a test. */
async function mapTask() {
  const loaded = await loadStudy(
    path.resolve(import.meta.dirname, "../../../../studies/examples/map-task"),
  );
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const checked = parseStudy({
    ...loaded.study,
    // The shortest delay a spell-check can run in, so it still runs.
    delay: { kind: "by-length", baseMs: 1000, perCharMs: 0, capMs: 1000 },
    name: `simulate-${randomUUID()}`,
    flow: loaded.study.flow.map((stage) =>
      stage.step === "activity" ? { ...stage, seconds: 20 } : stage,
    ),
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  return importStudy(t.db, checked.study, await testTeam(t.db));
}

test("simulated players take map-task through every cell, and the report says how", async () => {
  const version = await mapTask();
  const simulated = await simulate({
    databaseUrl: t.url,
    ...version,
    seed: 42,
    listenMs: 2000,
    withinMs: 120_000,
  });
  const text = reportText(simulated);
  if (process.env.SHOW_REPORT) console.log(text);
  // By default, one world for each of the design's eight cells.
  expect(
    simulated.cells.map((cell) => cell.worlds.length),
    text,
  ).toEqual(Array(8).fill(1));
  for (const world of simulated.cells.flatMap((cell) => cell.worlds)) {
    expect(world.missed, text).toEqual([]);
    expect(world.problems, text).toEqual([]);
    expect(world.endings, text).toEqual(["finished", "finished"]);
    expect(world.rounds.length, text).toBeGreaterThan(0);
    for (const round of world.rounds) expect(round.ended, text).not.toBe("not ended");
  }
  // The first player misses every check, and the second withdraws. The rest know the answers.
  const worldsSeen = simulated.cells.flatMap((cell) => cell.worlds);
  expect(worldsSeen.filter((world) => world.flagged).length, text).toBe(1);
  expect(
    simulated.cells.reduce((n, cell) => n + cell.worlds.reduce((m, w) => m + w.withdrew, 0), 0),
    text,
  ).toBe(1);
  expect(text).toContain("seed 42");
  // The export holds every field the Report and the case study ask for (REQUIRED_FIELDS), and an
  // answer to every question each person reached.
  expect(simulated.unfilled, text).toEqual([]);
  expect(simulated.unrun, text).toEqual([]);
  expect(simulated.ok, text).toBe(true);
  expect(text).toContain("All cells passed.");
  // The stand-in answered every spell-check: none failed, and so none went as typed for that.
  const checks = await t.db.execute<{ status: string; n: number }>(sql`
    select d.status, count(*)::int as n from mediations d
      join messages m on m.id = d.message_id
      join seats s on s.id = m.from_seat_id
      join worlds w on w.id = s.world_id
    where w.launch_id = ${simulated.launchId}
    group by d.status`);
  expect(checks.map((row) => row.status)).toEqual(["unchanged"]);
  // The stand-in was called, and cost the study nothing.
  expect(await spentUsd(t.db, version.studyId)).toBe(0);
}, 180_000);

test("a run that stalls fails, and the report names the stages nobody reached", async () => {
  const version = await mapTask();
  // Stopped after a few seconds, as a study that hangs partway would be.
  const simulated = await simulate({ databaseUrl: t.url, ...version, worlds: 1, withinMs: 4000 });
  const text = reportText(simulated);
  expect(simulated.ok, text).toBe(false);
  expect(text).toContain("FAILED");
  // Seated or not by then, the report says where people stopped.
  expect(text).toMatch(/never reached \w+: done|Never seated: .*, last at /);
}, 60_000);

test("a study with a real launch open isn't simulated", async () => {
  const version = await mapTask();
  const launched = await launchStudy(t.db, { ...version, by: "a test" });
  expect(launched.status).toBe("launched");
  await expect(simulate({ databaseUrl: t.url, ...version, worlds: 1 })).rejects.toThrow(
    SimulationRefused,
  );
  await stopLaunch(t.db, version.studyId, "a test");
});

test("a run stopped early closes its own launch, and never a real one opened meanwhile", async () => {
  const version = await mapTask();
  const stop = new AbortController();
  const running = simulate({ databaseUrl: t.url, ...version, worlds: 1, signal: stop.signal });
  // Someone stops the simulation by hand, and launches the study for real.
  let mine: string | undefined;
  for (let i = 0; i < 100 && !mine; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    [mine] = (
      await t.db
        .select({ id: launches.id })
        .from(launches)
        .where(eq(launches.studyId, version.studyId))
    ).map((launch) => launch.id);
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect((await stopLaunch(t.db, version.studyId, "a person")).status).toBe("stopped");
  const real = await launchStudy(t.db, { ...version, by: "a person" });
  expect(real.status).toBe("launched");
  stop.abort();
  const simulated = await running;
  expect(simulated.ok).toBe(false);
  const [still] = await t.db
    .select({ closedAt: launches.closedAt })
    .from(launches)
    .where(eq(launches.id, real.status === "launched" ? real.launchId : ""));
  expect(still?.closedAt).toBeNull();
  await stopLaunch(t.db, version.studyId, "a test");
}, 60_000);

/** The group-verdict example, every time in its scripts and rounds shrunk to a tenth. */
async function groupVerdict() {
  const loaded = await loadStudy(
    path.resolve(import.meta.dirname, "../../../../studies/examples/group-verdict"),
  );
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const shrink = 0.1;
  const checked = parseStudy({
    ...loaded.study,
    name: `simulate-${randomUUID()}`,
    scripts: Object.fromEntries(
      Object.entries(loaded.study.scripts ?? {}).map(([name, script]) => [
        name,
        {
          ...script,
          lines: script.lines.map((line) => ({
            ...line,
            at: Math.round(line.at * shrink * 10) / 10,
            ...(line.window && {
              window: { ...line.window, seconds: Math.ceil(line.window.seconds * shrink) },
            }),
          })),
        },
      ]),
    ),
    flow: loaded.study.flow.map((stage) =>
      stage.step === "activity" ? { ...stage, seconds: 10 } : stage,
    ),
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  return importStudy(t.db, checked.study, await testTeam(t.db), loaded.media);
}

test("simulated people open each scripted group and answer its question, but one stays silent", async () => {
  const version = await groupVerdict();
  const simulated = await simulate({ databaseUrl: t.url, ...version, seed: 7, withinMs: 150_000 });
  const text = reportText(simulated);
  if (process.env.SHOW_REPORT) console.log(text);
  // One world for each of the eight cells, each with one person and five rounds.
  expect(
    simulated.cells.map((cell) => cell.worlds.length),
    text,
  ).toEqual(Array(8).fill(1));
  const worldsSeen = simulated.cells.flatMap((cell) => cell.worlds);
  for (const world of worldsSeen) {
    expect(world.missed, text).toEqual([]);
    expect(world.problems, text).toEqual([]);
    expect(world.endings, text).toEqual(["finished"]);
    expect(
      world.rounds.map((round) => round.ended),
      text,
    ).toEqual(Array(5).fill("timer"));
  }
  // The silent person misses every window; everyone else answers every one.
  const missing = worldsSeen.filter((world) => world.rounds.some((r) => r.window === "missed"));
  expect(missing.length, text).toBe(1);
  expect(
    missing[0]?.rounds.map((round) => round.window),
    text,
  ).toEqual(Array(5).fill("missed"));
  for (const world of worldsSeen.filter((one) => !missing.includes(one))) {
    for (const round of world.rounds) expect(round.window, text).toMatch(/^answered/);
  }
  expect(text).toContain("missed its window");
  // In the Messenger look, the people react, quote, forward and open articles, by their seeds.
  const total = (what: "reactions" | "replies" | "forwards" | "articles") =>
    worldsSeen.reduce((sum, world) => sum + world.acted[what], 0);
  for (const what of ["reactions", "replies", "forwards", "articles"] as const) {
    expect(total(what), `${what}\n${text}`).toBeGreaterThan(0);
  }
  expect(text).toMatch(
    /the person reacted \d+ times?, replied \d+, forwarded \d+, opened \d+ articles?/,
  );
  expect(simulated.unfilled, text).toEqual([]);
  expect(simulated.ok, text).toBe(true);
}, 240_000);
