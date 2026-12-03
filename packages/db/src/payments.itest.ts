import path from "node:path";
import { loadStudy } from "@eutropia/study-files";
import { afterAll, beforeAll, expect, test } from "vitest";
import { draws, launches, ledger, participants, payments, prolificStatus } from "./schema.ts";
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

async function setup() {
  const loaded = await loadStudy(path.join(examples, "map-task"));
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const { versionId, studyId } = await importStudy(t.db, loaded.study, await testTeam(t.db));
  const [launch] = await t.db
    .insert(launches)
    .values({
      studyId,
      versionId,
      code: `code-${Math.random()}`,
      seed: 1,
      openedBy: "a test",
      closedAt: new Date(),
    })
    .returning({ id: launches.id });
  const world = await createWorld(t.db, versionId);
  const [person] = await t.db.insert(participants).values({}).returning({ id: participants.id });
  const seat = world.seats[0];
  if (!launch || !person || !seat) throw new Error("Setup failed.");
  return { launchId: launch.id, worldId: world.worldId, seatId: seat.seatId, personId: person.id };
}

test("a world is held to one live payment, and a refused one doesn't count", async () => {
  const { launchId, worldId } = await setup();
  const make = (status: string) =>
    t.db.insert(payments).values({ launchId, worldId, amountCents: 150, status });

  await make("refused");
  await make("set-up");
  // A second live payment for the world is refused.
  await expect(make("paying")).rejects.toThrow();
  await expect(make("paid")).rejects.toThrow();
  // Several refused or failed ones are fine.
  await make("failed");
  await make("refused");
  // A status that isn't one of the six is refused.
  await expect(make("lost")).rejects.toThrow();
});

test("the ledger holds one row for each person and reason", async () => {
  const { launchId, worldId, seatId, personId } = await setup();
  const [draw] = await t.db
    .insert(draws)
    .values({ worldId, stageKey: "judge-2", seatId })
    .returning({ id: draws.id });
  if (!draw) throw new Error("No draw.");
  const row = {
    launchId,
    worldId,
    participantId: personId,
    reason: "money:judge-2",
    drawId: draw.id,
  };
  await t.db.insert(ledger).values({ ...row, amountCents: 100 });
  await expect(t.db.insert(ledger).values({ ...row, amountCents: 100 })).rejects.toThrow();
  await expect(
    t.db.insert(ledger).values({ ...row, reason: "money:judge-3", amountCents: -1 }),
  ).rejects.toThrow();
  // A world's stage is drawn once.
  await expect(
    t.db.insert(draws).values({ worldId, stageKey: "judge-2", seatId }),
  ).rejects.toThrow();
});

test("a payment's amounts can't be negative, and a problem is at most 500 characters", async () => {
  const { launchId, worldId } = await setup();
  const base = { launchId, worldId, amountCents: 150, status: "failed" };
  await expect(t.db.insert(payments).values({ ...base, amountCents: -1 })).rejects.toThrow();
  await expect(t.db.insert(payments).values({ ...base, totalCents: -1 })).rejects.toThrow();
  await expect(
    t.db.insert(payments).values({ ...base, problem: "x".repeat(501) }),
  ).rejects.toThrow();
  await t.db.insert(payments).values({ ...base, totalCents: 0, problem: "x".repeat(500) });
  await expect(t.db.insert(prolificStatus).values({ problem: "x".repeat(501) })).rejects.toThrow();
  await t.db.insert(prolificStatus).values({ problem: "x".repeat(500) });
});
