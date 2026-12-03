import path from "node:path";
import { cellAt } from "@eutropia/core";
import { importStudy, launches } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy } from "@eutropia/study-files";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { runStudyCommand } from "./study.ts";

const example = path.resolve(import.meta.dirname, "../../../studies/examples/map-task");

let t: TestDb;
const saved = {
  url: process.env.DATABASE_URL,
  key: process.env.ANTHROPIC_API_KEY,
  token: process.env.PROLIFIC_TOKEN,
};

beforeAll(async () => {
  t = await withTestDb();
  // The command opens its own connection, to the test's database.
  process.env.DATABASE_URL = t.url;
  // The example calls Anthropic's models; launching only checks there's a key.
  process.env.ANTHROPIC_API_KEY = "a key for a test";
  // It pays bonuses; launching only checks there's a token. Nothing here reaches Prolific.
  process.env.PROLIFIC_TOKEN = "a token for a test";
  const loaded = await loadStudy(example);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  await importStudy(t.db, loaded.study, await testTeam(t.db));
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  process.env.DATABASE_URL = saved.url;
  process.env.ANTHROPIC_API_KEY = saved.key;
  process.env.PROLIFIC_TOKEN = saved.token;
  await t.close();
});

/** Runs a command, and returns its exit code and what it printed. */
async function run(...args: string[]) {
  const printed: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown = "") => {
    printed.push(String(line));
  });
  vi.spyOn(console, "error").mockImplementation((line: unknown = "") => {
    printed.push(String(line));
  });
  const code = await runStudyCommand(args);
  vi.restoreAllMocks();
  return { code, printed };
}

/** The numbered lines of the cell list, as the cell keys in order. */
const listed = (printed: string[]) =>
  printed.flatMap((line) => /^ +\d+ {2}(\S+)$/.exec(line)?.[1] ?? []);

test("a dry run prints a seed and the first two blocks of cells, and opens nothing", async () => {
  const { code, printed } = await run("launch", "map-task", "--dry-run");
  expect(code).toBe(0);
  const seedLine = printed.find((line) => line.startsWith("Seed: "));
  const seed = Number(seedLine?.slice("Seed: ".length));
  expect(Number.isInteger(seed)).toBe(true);
  const study = await loadStudy(example);
  if (!study.ok) throw new Error("expected the example");
  expect(listed(printed)).toEqual(
    Array.from({ length: 16 }, (_, position) => cellAt(study.study, seed, position).key),
  );
  expect(printed).toContain(
    `To launch with this list: pnpm study launch map-task 1 --seed ${seed}`,
  );
  expect(await t.db.$count(launches)).toBe(0);
});

test("a dry run with a seed, and the launch with it, print the same list, and the seed is kept", async () => {
  const dry = await run("launch", "map-task", "--dry-run", "--seed", "12345");
  expect(dry.code).toBe(0);
  expect(dry.printed).toContain("Seed: 12345");
  expect(await t.db.$count(launches)).toBe(0);

  const real = await run("launch", "map-task", "--seed", "12345");
  expect(real.code).toBe(0);
  expect(real.printed).toContain("Seed: 12345");
  expect(listed(real.printed)).toEqual(listed(dry.printed));
  expect(listed(real.printed)).toHaveLength(16);
  const [launch, ...more] = await t.db.select().from(launches);
  expect(more).toEqual([]);
  expect(launch?.seed).toBe(12345);
});

test("a seed that isn't a whole number in range is refused before anything is opened", async () => {
  const { code, printed } = await run("launch", "map-task", "--dry-run", "--seed", "1.5");
  expect(code).toBe(1);
  expect(printed).toContain('A seed is a whole number from 0 to 2147483647, not "1.5".');
});
