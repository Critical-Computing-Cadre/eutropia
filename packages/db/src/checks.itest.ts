import path from "node:path";
import { loadStudy } from "@eutropia/study-files";
import { afterAll, beforeAll, expect, test } from "vitest";
import { flaggedWorlds } from "./checks.ts";
import { checkTries } from "./schema.ts";
import { createWorld, importStudy } from "./studies.ts";
import { type TestDb, testTeam, withTestDb } from "./testing.ts";

const examples = path.resolve(import.meta.dirname, "../../../studies/examples");

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

/** A world of map-task, which has checks of two tries. */
async function mapTaskWorld() {
  const loaded = await loadStudy(path.join(examples, "map-task"));
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const { versionId } = await importStudy(t.db, loaded.study, await testTeam(t.db));
  return createWorld(t.db, versionId);
}

async function tried(seatId: string, stage: string, tries: boolean[]) {
  await t.db.insert(checkTries).values(
    tries.map((correct, index) => ({
      seatId,
      stageKey: stage,
      try: index + 1,
      option: correct ? "right" : "wrong",
      correct,
      state: "plain",
    })),
  );
}

test("two wrong tries out of two flag the world", async () => {
  const world = await mapTaskWorld();
  await tried(world.seats[0]?.seatId ?? "", "check-1", [false, false]);
  expect(await flaggedWorlds(t.db, [world.worldId])).toEqual(new Set([world.worldId]));
});

test("a wrong try and then a right one doesn't", async () => {
  const world = await mapTaskWorld();
  await tried(world.seats[0]?.seatId ?? "", "check-1", [false, true]);
  expect((await flaggedWorlds(t.db, [world.worldId])).size).toBe(0);
});

test("one wrong try alone doesn't, and nor does a world with no checks", async () => {
  const world = await mapTaskWorld();
  await tried(world.seats[0]?.seatId ?? "", "check-1", [false]);
  const quiet = await mapTaskWorld();
  expect((await flaggedWorlds(t.db, [world.worldId, quiet.worldId])).size).toBe(0);
});

test("only the worlds asked about are looked at, and none is none", async () => {
  const flagged = await mapTaskWorld();
  const other = await mapTaskWorld();
  await tried(flagged.seats[1]?.seatId ?? "", "check-2", [false, false]);
  expect(await flaggedWorlds(t.db, [other.worldId])).toEqual(new Set());
  expect(await flaggedWorlds(t.db, [])).toEqual(new Set());
  expect(await flaggedWorlds(t.db, [flagged.worldId, other.worldId])).toEqual(
    new Set([flagged.worldId]),
  );
});

test("the same try of the same check can't be written twice", async () => {
  const world = await mapTaskWorld();
  const seatId = world.seats[0]?.seatId ?? "";
  await tried(seatId, "check-1", [false]);
  await expect(tried(seatId, "check-1", [false])).rejects.toThrow();
});
