import { chmod, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { importStudy, launches, launchStudy, stopLaunch } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { runStudyCommand } from "./study.ts";

const example = path.resolve(import.meta.dirname, "../../../studies/examples/map-task");
const NAME = "quick-map-task";

let t: TestDb;
let version: { studyId: string; versionId: string };
const saved = process.env.DATABASE_URL;

beforeAll(async () => {
  t = await withTestDb();
  process.env.DATABASE_URL = t.url;
  // map-task with a short message delay and short rounds, so eight worlds take seconds, not minutes.
  const loaded = await loadStudy(example);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const checked = parseStudy({
    ...loaded.study,
    // The shortest delay a spell-check can run in, so it still runs.
    delay: { kind: "by-length", baseMs: 1000, perCharMs: 0, capMs: 1000 },
    name: NAME,
    flow: loaded.study.flow.map((stage) =>
      stage.step === "activity" ? { ...stage, seconds: 20 } : stage,
    ),
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  version = await importStudy(t.db, checked.study, await testTeam(t.db));
});
afterAll(async () => {
  process.env.DATABASE_URL = saved;
  await t.close();
});

async function run(...args: string[]) {
  const printed: string[] = [];
  const keep = (line: unknown = "") => {
    printed.push(String(line));
  };
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(keep);
  try {
    return { code: await runStudyCommand(args), printed: printed.join("\n") };
  } finally {
    vi.restoreAllMocks();
  }
}

test("pnpm study simulate writes its report, closes its launch, and exits 1 when cells are left out", async () => {
  // One world covers one of map-task's eight cells. The run with every cell, which passes, is in
  // apps/api/src/simulate/run.itest.ts: one of those at a time is enough load for the suite.
  // A folder that isn't there yet is made.
  const out = path.join(await mkdtemp(path.join(tmpdir(), "simulate-")), "reports");
  const { code, printed } = await run(
    "simulate",
    NAME,
    "--worlds",
    "1",
    "--seed",
    "5",
    "--out",
    out,
  );
  expect(code).toBe(1);
  expect(printed).toMatch(/^## Cell \S+: passed$/m);
  expect(printed.match(/Cell \S+ wasn't run/g)).toHaveLength(7);
  const written = await readFile(path.join(out, "simulate-report.md"), "utf8");
  expect(written).toContain("seed 5");
  expect(written).toContain("Some cells FAILED");
  // Its launch is marked, and closed.
  const made = await t.db.select().from(launches).where(eq(launches.studyId, version.studyId));
  expect(made.map((launch) => [launch.simulated, launch.closedAt !== null])).toEqual([
    [true, true],
  ]);
}, 180_000);

test("a --out folder that can't be written to is refused before the run, not after it", async () => {
  // As on staging, where the container's own folder belongs to another user.
  const out = await mkdtemp(path.join(tmpdir(), "simulate-"));
  await chmod(out, 0o555);
  const before = await t.db.select().from(launches).where(eq(launches.studyId, version.studyId));
  const refused = await run("simulate", NAME, "--worlds", "1", "--out", out);
  expect(refused.code).toBe(1);
  expect(refused.printed).toContain(`can't write the report to ${out}`);
  const after = await t.db.select().from(launches).where(eq(launches.studyId, version.studyId));
  expect(after).toHaveLength(before.length);
});

test("a study with a real launch open, or a bad --worlds, is refused", async () => {
  expect((await run("simulate", NAME, "--worlds", "0")).code).toBe(1);
  expect((await run("simulate", "no-such-study")).code).toBe(1);
  await launchStudy(t.db, { ...version, by: "a test" });
  const refused = await run("simulate", NAME);
  expect(refused.code).toBe(1);
  expect(refused.printed).toMatch(/has a launch open/);
  await stopLaunch(t.db, version.studyId, "a test");
});
