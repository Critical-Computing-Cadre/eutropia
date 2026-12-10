import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { blockedIds, importStudy } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { runStudyCommand } from "./study.ts";

// Launching and blocking for a study that recruits by a panel's link (ADR 40).

const examples = path.resolve(import.meta.dirname, "../../../studies/examples");
const saved = process.env.DATABASE_URL;
let t: TestDb;

beforeAll(async () => {
  t = await withTestDb();
  process.env.DATABASE_URL = t.url;
  const loaded = await loadStudy(path.join(examples, "day-out"));
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const checked = parseStudy({
    ...loaded.study,
    name: "by-panel",
    flow: [
      { key: "consent", step: "page", blocks: [], decline: "No thanks" },
      // A short chat, so a simulation takes seconds.
      ...loaded.study.flow.map((stage) =>
        stage.step === "activity" ? { ...stage, seconds: 5 } : stage,
      ),
    ],
    recruit: {
      from: "link",
      links: {
        finished: "https://panel.example/complete?uid={id}",
        declined: "https://panel.example/screenout?uid={id}",
      },
    },
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  await importStudy(t.db, checked.study, await testTeam(t.db));
});
afterAll(async () => {
  process.env.DATABASE_URL = saved;
  await t.close();
});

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

test("a link study can be simulated: simulated players need no panel id", async () => {
  const out = await mkdtemp(path.join(tmpdir(), "simulate-"));
  const { printed } = await run("simulate", "by-panel", "--out", out);
  const report = printed.join("\n");
  // Everyone got in and finished. (day-out's own labels leave a field empty, which is its matter.)
  expect(report).not.toContain("no-id");
  expect(report.match(/: finished, finished\./g)).toHaveLength(4);
});

test("launching a link study prints the link for the panel and the return links to set up", async () => {
  const { code, printed } = await run("launch", "by-panel", "--base", "https://app.example");
  expect(code).toBe(0);
  const link = printed.find((line) => line.startsWith("  https://app.example/?study="));
  const studyCode = /study=([^&]+)/.exec(link ?? "")?.[1];
  expect(printed).toContain(
    "Give the panel this as the study's link, with its own id placeholder after id=:",
  );
  expect(printed).toContain(`  https://app.example/?study=${studyCode}&id=`);
  expect(printed).toContain("Set these return links up in the panel:");
  expect(printed).toContain("  finished      https://panel.example/complete?uid={id}");
  expect(printed).toContain("  declined      https://panel.example/screenout?uid={id}");
  expect(printed).toContain("  dropped       (none: they see the ending page only)");
  expect(printed.join("\n")).not.toContain("Prolific");
});

test("block, unblock and blocked take --source link, and refuse any other source", async () => {
  expect((await run("block", "p-1", "--source", "link")).code).toBe(0);
  const rows = await t.db.select().from(blockedIds);
  expect(rows.map((row) => [row.source, row.externalId])).toEqual([["link", "p-1"]]);
  expect((await run("blocked", "--source", "link")).printed.join("\n")).toContain("1");
  expect((await run("unblock", "p-1", "--source", "link")).code).toBe(0);
  expect(await t.db.$count(blockedIds)).toBe(0);

  const wrong = await run("block", "p-2", "--source", "mturk");
  expect(wrong.code).toBe(1);
  expect(wrong.printed).toContain("--source must be prolific or link");
});

test("blocking for a link study by name blocks panel ids, and every line says which kind", async () => {
  const added = await run("block", "p-9", "--study", "by-panel");
  expect(added.code).toBe(0);
  expect(added.printed.join("\n")).toContain("panel IDs");
  const rows = await t.db.select().from(blockedIds);
  expect(rows.map((row) => [row.source, row.externalId])).toEqual([["link", "p-9"]]);
  expect((await run("blocked", "--study", "by-panel")).printed.join("\n")).toContain(
    "1 panel IDs are kept out of the study by-panel.",
  );
  // Without a study, it's Prolific's list, as it always was, and it says so.
  expect((await run("blocked")).printed.join("\n")).toContain("Prolific IDs");
});
