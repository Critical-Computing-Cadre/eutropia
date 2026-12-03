import { cells } from "@eutropia/core";
import { parseStudy } from "@eutropia/study-files";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { launchStudy, stopLaunch } from "./launches.ts";
import { events, launches, teams, worlds } from "./schema.ts";
import { createWorld, findVersion, importStudy, latestVersion } from "./studies.ts";
import { type TestDb, testTeam, withTestDb } from "./testing.ts";

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

function study(name: string) {
  const result = parseStudy({
    name,
    title: "Two people in a chat",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    design: {
      factors: [{ key: "labels", levels: [{ key: "shown" }, { key: "hidden" }] }],
      fill: { kind: "blocks", size: 2 },
    },
  });
  if (!result.ok) throw new Error(result.problems.join(" "));
  return result.study;
}

async function imported(name: string) {
  const made = await importStudy(t.db, study(name), await testTeam(t.db));
  return { ...made, by: "a test" };
}

test("a launch gets a code, a seed, and a line in the log", async () => {
  const version = await imported("first");
  const launched = await launchStudy(t.db, version);
  if (launched.status !== "launched") throw new Error("expected a launch");
  expect(launched.code).toMatch(/^[a-z0-9]{12}$/);
  expect(Number.isInteger(launched.seed)).toBe(true);

  const [row] = await t.db.select().from(launches).where(eq(launches.id, launched.launchId));
  expect(row).toMatchObject({
    studyId: version.studyId,
    versionId: version.versionId,
    code: launched.code,
    seed: launched.seed,
    nextPosition: 0,
    openedBy: "a test",
    closedAt: null,
  });
  const logged = await t.db.select().from(events).where(eq(events.type, "study.launched"));
  expect(logged.map((event) => event.payload)).toContainEqual({
    launchId: launched.launchId,
    studyId: version.studyId,
    versionId: version.versionId,
    seed: launched.seed,
  });
});

test("a launch given a seed keeps that seed, so its cells are the ones worked out before", async () => {
  const version = await imported("seeded");
  const launched = await launchStudy(t.db, { ...version, seed: 12345 });
  if (launched.status !== "launched") throw new Error("expected a launch");
  expect(launched.seed).toBe(12345);
  const [row] = await t.db.select().from(launches).where(eq(launches.id, launched.launchId));
  expect(row?.seed).toBe(12345);
});

test("a seed that isn't a whole number from 0 below 2^31 is refused", async () => {
  const version = await imported("badly-seeded");
  for (const seed of [-1, 1.5, 2 ** 31]) {
    await expect(launchStudy(t.db, { ...version, seed })).rejects.toThrow(
      `A seed is a whole number from 0 to 2147483647, not ${seed}.`,
    );
  }
  expect(await t.db.$count(launches, eq(launches.studyId, version.studyId))).toBe(0);
});

test("a study that's already open isn't launched again, and says which link is open", async () => {
  const version = await imported("second");
  const first = await launchStudy(t.db, version);
  const again = await launchStudy(t.db, version);
  expect(again).toEqual({ status: "already-open", code: first.code });
  expect(await t.db.$count(launches, eq(launches.studyId, version.studyId))).toBe(1);
});

test("two launches of one study at the same moment make one launch", async () => {
  for (let round = 0; round < 20; round++) {
    const version = await imported(`race-${round}`);
    const both = await Promise.all([launchStudy(t.db, version), launchStudy(t.db, version)]);
    expect(both.map((result) => result.status).toSorted()).toEqual(["already-open", "launched"]);
    expect(both[0]?.code).toBe(both[1]?.code);
    expect(await t.db.$count(launches, eq(launches.studyId, version.studyId))).toBe(1);
  }
});

test("stopping closes the launch, and the study can then be launched again", async () => {
  const version = await imported("third");
  const first = await launchStudy(t.db, version);
  expect(await stopLaunch(t.db, version.studyId, "someone")).toEqual({
    status: "stopped",
    code: first.code,
  });
  const [closed] = await t.db.select().from(launches).where(eq(launches.code, first.code));
  expect(closed?.closedAt).toBeInstanceOf(Date);
  expect(closed?.closedBy).toBe("someone");
  expect(await t.db.$count(events, eq(events.type, "study.stopped"))).toBeGreaterThan(0);

  expect(await stopLaunch(t.db, version.studyId, "someone")).toEqual({ status: "not-open" });

  const second = await launchStudy(t.db, version);
  expect(second.status).toBe("launched");
  expect(second.code).not.toBe(first.code);
});

test("a version of another study can't be launched under this one", async () => {
  const one = await imported("fourth");
  const other = await imported("fifth");
  await expect(
    launchStudy(t.db, { studyId: one.studyId, versionId: other.versionId, by: "a test" }),
  ).rejects.toThrow(/version/);
});

test("two teams can each have a study with the same name", async () => {
  const mine = await testTeam(t.db);
  const [theirs] = await t.db
    .insert(teams)
    .values({ name: "Another lab", slug: "another-lab" })
    .returning({ id: teams.id });
  if (!theirs) throw new Error("expected a team");

  const a = await importStudy(t.db, study("shared-name"), mine);
  const b = await importStudy(t.db, study("shared-name"), theirs.id);
  expect(b.studyId).not.toBe(a.studyId);
  expect(b.number).toBe(1);
  const again = await importStudy(t.db, study("shared-name"), theirs.id);
  expect(again).toMatchObject({ studyId: b.studyId, number: 2 });

  expect(await latestVersion(t.db, mine, "shared-name")).toEqual({
    studyId: a.studyId,
    versionId: a.versionId,
    number: 1,
  });
  expect(await findVersion(t.db, theirs.id, "shared-name", 1)).toMatchObject({
    versionId: b.versionId,
  });
  expect(await findVersion(t.db, theirs.id, "shared-name", 9)).toBeNull();
  expect(await latestVersion(t.db, theirs.id, "nothing")).toBeNull();
});

test("a world made for a launch holds its cell and its position", async () => {
  const version = await imported("sixth");
  const launched = await launchStudy(t.db, version);
  if (launched.status !== "launched") throw new Error("expected a launch");
  const cell = cells(study("sixth"))[1];
  if (!cell) throw new Error("expected two cells");

  const made = await createWorld(t.db, version.versionId, {
    launchId: launched.launchId,
    position: 0,
    cell,
  });
  const [world] = await t.db.select().from(worlds).where(eq(worlds.id, made.worldId));
  expect(world).toMatchObject({
    launchId: launched.launchId,
    position: 0,
    cellKey: "hidden",
    cell: { labels: "hidden" },
  });
  const [logged] = await t.db
    .select()
    .from(events)
    .where(and(eq(events.worldId, made.worldId), eq(events.type, "world.created")));
  expect(logged?.payload).toMatchObject({
    launchId: launched.launchId,
    position: 0,
    cellKey: "hidden",
  });

  // The database itself refuses a second world at the same place in a launch.
  await expect(
    createWorld(t.db, version.versionId, { launchId: launched.launchId, position: 0, cell }),
  ).rejects.toThrow();
});

test("a world made on its own can be given a cell, and has none of a launch's", async () => {
  const version = await imported("seventh");
  const cell = cells(study("seventh"))[0];
  if (!cell) throw new Error("expected a cell");
  const withCell = await createWorld(t.db, version.versionId, {
    cell: cells(study("seventh"))[1] ?? cell,
  });
  const plain = await createWorld(t.db, version.versionId);
  const rows = await t.db.select().from(worlds).where(eq(worlds.studyVersionId, version.versionId));
  expect(rows.find((row) => row.id === withCell.worldId)).toMatchObject({
    launchId: null,
    position: null,
    cellKey: "hidden",
  });
  // With nothing said, a world gets the first cell of its study's design.
  expect(rows.find((row) => row.id === plain.worldId)).toMatchObject({
    cellKey: "shown",
    cell: { labels: "shown" },
  });
});

test("a world can't be given a cell its study doesn't have", async () => {
  const version = await imported("eighth");
  await expect(
    createWorld(t.db, version.versionId, { cell: { key: "blue", levels: { labels: "blue" } } }),
  ).rejects.toThrow(/cell/);
});

test("a world is given its study's own cell, whatever levels the caller names with the key", async () => {
  const version = await imported("ninth");
  const made = await createWorld(t.db, version.versionId, {
    cell: { key: "hidden", levels: { labels: "shown" } },
  });
  const [world] = await t.db.select().from(worlds).where(eq(worlds.id, made.worldId));
  expect(world).toMatchObject({ cellKey: "hidden", cell: { labels: "hidden" } });
});

function recruiting(name: string, codes?: "each" | "one") {
  const result = parseStudy({
    name,
    title: "Two people in a chat",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    recruit: { from: "prolific", ...(codes ? { codes } : {}) },
    flow: [
      { key: "consent", step: "page", blocks: [], decline: "I don't agree" },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  if (!result.ok) throw new Error(result.problems.join(" "));
  return result.study;
}

test("a launch of a Prolific study makes a code for each ending, new every launch", async () => {
  const made = await importStudy(t.db, recruiting("coded"), await testTeam(t.db));
  const first = await launchStudy(t.db, { ...made, by: "a test" });
  if (first.status !== "launched") throw new Error("expected a launch");
  // The database keeps the codes in its own order.
  expect(Object.keys(first.codes).toSorted()).toEqual([
    "declined",
    "dropped",
    "finished",
    "left",
    "no-partner",
    "partner-left",
  ]);
  const [row] = await t.db.select().from(launches).where(eq(launches.id, first.launchId));
  expect(row?.codes).toEqual(first.codes);

  await stopLaunch(t.db, made.studyId, "a test");
  const second = await launchStudy(t.db, { ...made, by: "a test" });
  if (second.status !== "launched") throw new Error("expected a launch");
  expect(second.codes.finished).not.toBe(first.codes.finished);
  expect(second.codes.declined).not.toBe(first.codes.declined);

  // The log is read by more people than the codes should reach.
  const logged = JSON.stringify(await t.db.select().from(events));
  for (const code of [...Object.values(first.codes), ...Object.values(second.codes)]) {
    expect(logged).not.toContain(code);
  }
});

test("a study that asks for one code gets one, and a study that doesn't recruit gets none", async () => {
  const team = await testTeam(t.db);
  const one = await importStudy(t.db, recruiting("one-code", "one"), team);
  const launched = await launchStudy(t.db, { ...one, by: "a test" });
  if (launched.status !== "launched") throw new Error("expected a launch");
  expect(Object.keys(launched.codes)).toEqual(["finished"]);

  const plain = await launchStudy(t.db, await imported("no-codes"));
  if (plain.status !== "launched") throw new Error("expected a launch");
  expect(plain.codes).toEqual({});
});
