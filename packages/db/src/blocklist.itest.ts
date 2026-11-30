import { parseStudy } from "@eutropia/study-files";
import { afterAll, beforeAll, expect, test } from "vitest";
import { blockIds, countBlocked, isBlocked, unblockIds } from "./blocklist.ts";
import { blockedIds, teams } from "./schema.ts";
import { importStudy } from "./studies.ts";
import { type TestDb, testTeam, withTestDb } from "./testing.ts";

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

async function studyOf(teamId: string, name: string): Promise<string> {
  const result = parseStudy({
    name,
    title: "Two people in a chat",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
  });
  if (!result.ok) throw new Error(result.problems.join(" "));
  return (await importStudy(t.db, result.study, teamId)).studyId;
}

async function otherTeam(slug: string): Promise<string> {
  const [team] = await t.db.insert(teams).values({ name: slug, slug }).returning({ id: teams.id });
  if (!team) throw new Error("expected a team");
  return team.id;
}

const prolific = "prolific" as const;

test("an id blocked for a team is blocked for each of its studies, and for nobody else's", async () => {
  const teamId = await testTeam(t.db);
  const theirs = await otherTeam("blocklist-other");
  const [mine, second, far] = [
    await studyOf(teamId, "one"),
    await studyOf(teamId, "two"),
    await studyOf(theirs, "one"),
  ];
  expect(await blockIds(t.db, { teamId, source: prolific, ids: ["pid-1", "pid-2"] })).toEqual({
    added: 2,
    already: 0,
  });
  for (const studyId of [mine, second]) {
    expect(await isBlocked(t.db, { teamId, studyId, source: prolific, externalId: "pid-1" })).toBe(
      true,
    );
  }
  expect(
    await isBlocked(t.db, { teamId: theirs, studyId: far, source: prolific, externalId: "pid-1" }),
  ).toBe(false);
  expect(
    await isBlocked(t.db, { teamId, studyId: mine, source: prolific, externalId: "pid-9" }),
  ).toBe(false);
});

test("an id blocked for one study isn't blocked for the team's other study", async () => {
  const teamId = await otherTeam("blocklist-per-study");
  const [one, two] = [await studyOf(teamId, "one"), await studyOf(teamId, "two")];
  await blockIds(t.db, { teamId, studyId: one, source: prolific, ids: ["pid-3"], note: "pilot" });
  expect(
    await isBlocked(t.db, { teamId, studyId: one, source: prolific, externalId: "pid-3" }),
  ).toBe(true);
  expect(
    await isBlocked(t.db, { teamId, studyId: two, source: prolific, externalId: "pid-3" }),
  ).toBe(false);
  expect(await countBlocked(t.db, teamId, one)).toBe(1);
  expect(await countBlocked(t.db, teamId)).toBe(0);
  const [row] = await t.db.select().from(blockedIds);
  expect(row).toBeDefined();
});

test("adding an id twice keeps one row, and unblocking removes it", async () => {
  const teamId = await otherTeam("blocklist-twice");
  const studyId = await studyOf(teamId, "one");
  await blockIds(t.db, { teamId, source: prolific, ids: ["pid-4"] });
  expect(
    await blockIds(t.db, { teamId, source: prolific, ids: ["pid-4", "pid-5", "pid-5"] }),
  ).toEqual({ added: 1, already: 1 });
  expect(await countBlocked(t.db, teamId)).toBe(2);

  expect(await unblockIds(t.db, { teamId, source: prolific, ids: ["pid-4", "nobody"] })).toBe(1);
  expect(await isBlocked(t.db, { teamId, studyId, source: prolific, externalId: "pid-4" })).toBe(
    false,
  );
  expect(await countBlocked(t.db, teamId)).toBe(1);
});

test("an id that's too long or has a space is refused by name, and nothing is added", async () => {
  const teamId = await otherTeam("blocklist-bad");
  await expect(
    blockIds(t.db, { teamId, source: prolific, ids: ["fine", "not fine"] }),
  ).rejects.toThrow('"not fine" isn\'t an id');
  await expect(blockIds(t.db, { teamId, source: prolific, ids: ["x".repeat(65)] })).rejects.toThrow(
    "isn't an id",
  );
  expect(await countBlocked(t.db, teamId)).toBe(0);
});
