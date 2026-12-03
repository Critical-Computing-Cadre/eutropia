import path from "node:path";
import { createWorld, importStudy, modelJobs } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy } from "@eutropia/study-files";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { addJob } from "./jobs.ts";

const examples = path.resolve(import.meta.dirname, "../../../studies/examples");

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

async function seatId() {
  const loaded = await loadStudy(path.join(examples, "map-task"));
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const { versionId } = await importStudy(t.db, loaded.study, await testTeam(t.db));
  const world = await createWorld(t.db, versionId);
  return world.seats[0]?.seatId ?? "";
}

test("two spell jobs for one seat both stay queued", async () => {
  const seat = await seatId();
  await t.db.transaction(async (tx) => {
    await addJob(tx, { kind: "spell", seatId: seat });
    await addJob(tx, { kind: "spell", seatId: seat });
  });
  const rows = await t.db.select().from(modelJobs).where(eq(modelJobs.seatId, seat));
  expect(rows).toHaveLength(2);
});

test("a newer suggest job still replaces one not yet taken", async () => {
  const seat = await seatId();
  await t.db.transaction(async (tx) => {
    await addJob(tx, { kind: "suggest", seatId: seat });
    await addJob(tx, { kind: "suggest", seatId: seat });
  });
  const rows = await t.db.select().from(modelJobs).where(eq(modelJobs.seatId, seat));
  expect(rows).toHaveLength(1);
});
