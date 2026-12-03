import { answers, draws, events, ledger, participants, replacements, seats } from "@eutropia/db";
import { type TestDb, withTestDb } from "@eutropia/db/testing";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { leaveStudy } from "../dropouts.ts";
import { endChatOnReport } from "../flow/advance.ts";
import { oweBonuses } from "./ledger.ts";
import {
  answerMoney as answer,
  finishPeople,
  JUDGES,
  makePair,
  type Pair,
  SPLITS,
} from "./test-pairs.ts";

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

/**
 * A launch, and one world in it in the cell asked for. Each seat is held by a person, unless
 * `ai` names a seat an AI holds.
 */
function pair(options: { noBonuses?: boolean; cell?: string; ai?: string } = {}) {
  return makePair(t.db, options);
}

/** Each seat answers `money` in the stages given, with its split. */
function answerMoney(p: Pair, keys: string[], stages: string[] = JUDGES) {
  return answer(t.db, p, keys, stages);
}

function finish(...ids: string[]) {
  return finishPeople(t.db, ...ids);
}

async function drawsOf(worldId: string) {
  return t.db.select().from(draws).where(eq(draws.worldId, worldId));
}

async function ledgerOf(worldId: string) {
  return t.db.select().from(ledger).where(eq(ledger.worldId, worldId));
}

/** Runs the sweep until it finds nothing more to do, so other tests' worlds don't crowd it. */
async function owe() {
  for (let i = 0; i < 10; i++) {
    if ((await oweBonuses(t.db)) === 0) return;
  }
}

test("a pair that finishes is owed, for each round, the drawn partner's split", async () => {
  const p = await pair();
  await answerMoney(p, ["a", "b"]);
  await finish(p.person("a"), p.person("b"));
  await owe();

  const drawn = await drawsOf(p.worldId);
  expect(drawn.map((draw) => draw.stageKey).toSorted()).toEqual(JUDGES);
  const owed = await ledgerOf(p.worldId);
  expect(owed).toHaveLength(8);
  for (const draw of drawn) {
    const writer = draw.seatId === p.seat("a") ? "a" : "b";
    const other = writer === "a" ? "b" : "a";
    const split = SPLITS[writer];
    if (!split) throw new Error("no split");
    const row = (key: string) =>
      owed.find((r) => r.participantId === p.person(key) && r.reason === `money:${draw.stageKey}`);
    expect(row(writer)?.amountCents).toBe(split.you);
    expect(row(other)?.amountCents).toBe(split.partner);
    expect(row(writer)?.drawId).toBe(draw.id);
    expect(row(writer)?.launchId).toBe(p.launchId);
  }
  // Each person's total is the sum of their rows.
  const total = (key: string) =>
    owed.filter((r) => r.participantId === p.person(key)).reduce((s, r) => s + r.amountCents, 0);
  expect(total("a") + total("b")).toBe(4 * 50);

  const recorded = await t.db
    .select()
    .from(events)
    .where(and(eq(events.worldId, p.worldId), inArray(events.type, ["bonus.drawn", "bonus.owed"])));
  expect(recorded.filter((e) => e.type === "bonus.drawn")).toHaveLength(4);
  expect(recorded.filter((e) => e.type === "bonus.owed")).toHaveLength(8);
  // A second run adds nothing.
  await owe();
  expect(await drawsOf(p.worldId)).toHaveLength(4);
  expect(await ledgerOf(p.worldId)).toHaveLength(8);
});

test("a stage only one person answered draws that person; one nobody answered owes nothing", async () => {
  const p = await pair();
  await answerMoney(p, ["a", "b"], ["judge-1", "judge-2"]);
  await answerMoney(p, ["b"], ["judge-3"]);
  await finish(p.person("a"), p.person("b"));
  await owe();

  const drawn = await drawsOf(p.worldId);
  expect(drawn.map((draw) => draw.stageKey).toSorted()).toEqual(["judge-1", "judge-2", "judge-3"]);
  expect(drawn.find((draw) => draw.stageKey === "judge-3")?.seatId).toBe(p.seat("b"));
  const owed = await ledgerOf(p.worldId);
  expect(owed).toHaveLength(6);
  const third = owed.filter((r) => r.reason === "money:judge-3");
  expect(third.find((r) => r.participantId === p.person("b"))?.amountCents).toBe(35);
  expect(third.find((r) => r.participantId === p.person("a"))?.amountCents).toBe(15);
});

test("a zero amount is still owed, as a row", async () => {
  const p = await pair();
  for (const key of ["a", "b"]) {
    await t.db.insert(answers).values({
      seatId: p.seat(key),
      stageKey: "judge-1",
      questionKey: "money",
      value: { you: 50, partner: 0 },
    });
  }
  await finish(p.person("a"), p.person("b"));
  await owe();
  const owed = await ledgerOf(p.worldId);
  expect(owed.map((r) => r.amountCents).toSorted((x, y) => x - y)).toEqual([0, 50]);
});

test("nothing is owed until both have finished", async () => {
  const p = await pair();
  await answerMoney(p, ["a", "b"]);
  await finish(p.person("a"));
  await owe();
  expect(await drawsOf(p.worldId)).toHaveLength(0);
  expect(await ledgerOf(p.worldId)).toHaveLength(0);

  await finish(p.person("b"));
  await owe();
  expect(await ledgerOf(p.worldId)).toHaveLength(8);
});

test("a pair where one person left, or was dropped, gets nothing", async () => {
  const left = await pair();
  await answerMoney(left, ["a", "b"]);
  await finish(left.person("a"));
  await leaveStudy(t.db, left.person("b"));

  const dropped = await pair();
  await answerMoney(dropped, ["a", "b"]);
  await finish(dropped.person("a"));
  await t.db
    .update(participants)
    .set({ ending: "dropped", endedAt: new Date() })
    .where(eq(participants.id, dropped.person("b")));

  await owe();
  for (const p of [left, dropped]) {
    expect(await drawsOf(p.worldId)).toHaveLength(0);
    expect(await ledgerOf(p.worldId)).toHaveLength(0);
  }
});

test("a pair whose chat ended in a report gets nothing, though both finish", async () => {
  // In b-1 the stages a world needs are judge-2 and judge-3. A report in round 4, once they're
  // answered, leaves the world complete, so it isn't replaced: only the move says it was cut short.
  const p = await pair({ cell: "b-1" });
  await answerMoney(p, ["a", "b"], ["judge-1", "judge-2", "judge-3"]);
  await t.db
    .update(seats)
    .set({ stageKey: "round-4" })
    .where(inArray(seats.id, [p.seat("a"), p.seat("b")]));
  await endChatOnReport(t.db, p.person("a"));
  const [moved] = await t.db
    .select({ stageKey: seats.stageKey })
    .from(seats)
    .where(eq(seats.id, p.seat("b")));
  expect(moved?.stageKey).toBe("end-survey");
  expect(await t.db.$count(replacements, eq(replacements.replacedWorldId, p.worldId))).toBe(0);
  await finish(p.person("a"), p.person("b"));

  await owe();
  expect(await drawsOf(p.worldId)).toHaveLength(0);
  expect(await ledgerOf(p.worldId)).toHaveLength(0);
});

test("a replaced pair gets nothing, even if both finish", async () => {
  const p = await pair();
  await answerMoney(p, ["a", "b"]);
  await t.db.insert(replacements).values({
    launchId: p.launchId,
    replacedWorldId: p.worldId,
    cellKey: "a-1",
    cell: {},
  });
  await finish(p.person("a"), p.person("b"));
  await owe();
  expect(await drawsOf(p.worldId)).toHaveLength(0);
  expect(await ledgerOf(p.worldId)).toHaveLength(0);
});

test("a world with an AI in a seat gets nothing", async () => {
  const p = await pair({ ai: "b" });
  await answerMoney(p, ["a", "b"]);
  await finish(p.person("a"), p.person("b"));
  await owe();
  expect(await drawsOf(p.worldId)).toHaveLength(0);
  expect(await ledgerOf(p.worldId)).toHaveLength(0);
});

test("a study without bonuses owes nothing", async () => {
  const p = await pair({ noBonuses: true });
  await answerMoney(p, ["a", "b"]);
  await finish(p.person("a"), p.person("b"));
  await owe();
  expect(await drawsOf(p.worldId)).toHaveLength(0);
  expect(await ledgerOf(p.worldId)).toHaveLength(0);
});

test("a draw made before a crash is used, not drawn again", async () => {
  const p = await pair();
  await answerMoney(p, ["a", "b"]);
  await finish(p.person("a"), p.person("b"));
  // As if a run drew b's split for round 1, and stopped before writing what's owed.
  const [kept] = await t.db
    .insert(draws)
    .values({ worldId: p.worldId, stageKey: "judge-1", seatId: p.seat("b") })
    .returning();
  await owe();

  const drawn = await drawsOf(p.worldId);
  expect(drawn).toHaveLength(4);
  expect(drawn.find((draw) => draw.stageKey === "judge-1")).toEqual(kept);
  const first = (await ledgerOf(p.worldId)).filter((r) => r.reason === "money:judge-1");
  expect(first.find((r) => r.participantId === p.person("b"))?.amountCents).toBe(35);
  expect(first.find((r) => r.participantId === p.person("a"))?.amountCents).toBe(15);
  expect(first.every((r) => r.drawId === kept?.id)).toBe(true);
  // Only the three drawn in the run are recorded as drawn.
  expect(
    await t.db.$count(events, and(eq(events.worldId, p.worldId), eq(events.type, "bonus.drawn"))),
  ).toBe(3);
});

test("two runs at once owe a pair once", async () => {
  // Earlier tests' worlds are done with, so both runs look at this one.
  await owe();
  const p = await pair();
  await answerMoney(p, ["a", "b"]);
  await finish(p.person("a"), p.person("b"));
  const [one, two] = await Promise.all([oweBonuses(t.db), oweBonuses(t.db)]);
  expect((one ?? 0) + (two ?? 0)).toBe(8);
  expect(await drawsOf(p.worldId)).toHaveLength(4);
  expect(await ledgerOf(p.worldId)).toHaveLength(8);
  expect(
    await t.db.$count(events, and(eq(events.worldId, p.worldId), eq(events.type, "bonus.owed"))),
  ).toBe(8);
});
