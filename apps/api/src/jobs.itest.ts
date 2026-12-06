import path from "node:path";
import { createWorld, importStudy, modelJobs } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy } from "@eutropia/study-files";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { makePair } from "./bonuses/test-pairs.ts";
import { addJob, takeJobs } from "./jobs.ts";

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

test("a simulation's copy takes only its own launch's jobs, and other copies never take them", async () => {
  // A simulation's server answers with a stand-in model, and the others with the real one: each
  // has to keep to its own launches' jobs, wherever they share a database (ADR 35).
  const real = await makePair(t.db);
  const simulated = await makePair(t.db, { simulated: true });
  const seats = [real.seat("a"), simulated.seat("a")];
  await t.db.transaction(async (tx) => {
    for (const seat of seats) await addJob(tx, { kind: "spell", seatId: seat });
  });
  const ours = (jobs: { seatId: string }[]) =>
    jobs.map((job) => job.seatId).filter((seat) => seats.includes(seat));

  expect(ours(await takeJobs(t.db, "a simulation", 50, simulated.launchId))).toEqual([
    simulated.seat("a"),
  ]);
  expect(ours(await takeJobs(t.db, "an ordinary copy", 50))).toEqual([real.seat("a")]);
  // The ordinary copy never takes the simulation's, even once it looks abandoned.
  await t.db
    .update(modelJobs)
    .set({ takenAt: new Date(0) })
    .where(eq(modelJobs.seatId, simulated.seat("a")));
  expect(ours(await takeJobs(t.db, "an ordinary copy", 50))).toEqual([]);
});
