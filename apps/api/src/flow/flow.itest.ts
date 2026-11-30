import path from "node:path";
import { answers, createWorld, events, importStudy, seats } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy } from "@eutropia/study-files";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { continueFrom, enterFlow, noteOpened, submitAnswers } from "./advance.ts";
import { flowView } from "./view.ts";

const examples = path.resolve(import.meta.dirname, "../../../../studies/examples");

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

/** A fresh world of the day-out example, with both seats arrived. Returns seat ids by key. */
async function world() {
  const loaded = await loadStudy(path.join(examples, "day-out"));
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const { versionId } = await importStudy(
    t.db,
    {
      ...loaded.study,
      name: `study-${crypto.randomUUID()}`,
    },
    await testTeam(t.db),
  );
  const made = await createWorld(t.db, versionId);
  const ids = new Map(made.seats.map((seat) => [seat.key, seat.seatId]));
  const seat = (role: string): string => {
    const id = ids.get(role);
    if (!id) throw new Error(`This world has no seat ${role}.`);
    return id;
  };
  for (const id of ids.values()) await enterFlow(t.db, id);
  return { worldId: made.worldId, seat };
}

async function stageOf(seatId: string): Promise<string> {
  return (await flowView(t.db, seatId)).view.key;
}

async function entered(seatId: string): Promise<string[]> {
  const rows = await t.db
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.seatId, seatId), eq(events.type, "stage.entered")))
    .orderBy(asc(events.id));
  return rows.map((row) => (row.payload as { stage: string }).stage);
}

const BEFORE = { often: 3, weather: "in" };

test("a seat starts on the first stage, with the page's text", async () => {
  const w = await world();
  const flow = await flowView(t.db, w.seat("a"));
  expect(flow.version).toBe(1);
  expect(Math.abs(new Date(flow.now).getTime() - Date.now())).toBeLessThan(5000);
  expect(flow.view).toMatchObject({
    key: "welcome",
    kind: "page",
    step: 1,
    of: 6,
    button: "Start",
  });
  if (flow.view.kind !== "page") throw new Error("expected a page");
  expect(flow.view.blocks[0]).toEqual({
    kind: "heading",
    level: 1,
    spans: [{ text: "Plan a day out" }],
  });
  expect(await entered(w.seat("a"))).toEqual(["welcome"]);
});

test("arriving twice doesn't start a seat again", async () => {
  const w = await world();
  await continueFrom(t.db, w.seat("a"), "welcome");
  await enterFlow(t.db, w.seat("a"));
  expect(await stageOf(w.seat("a"))).toBe("before");
});

test("continue moves on from the stage the seat is on, and from no other", async () => {
  const w = await world();
  const a = w.seat("a");
  await continueFrom(t.db, a, "welcome");
  expect(await stageOf(a)).toBe("before");
  expect((await flowView(t.db, a)).version).toBe(2);

  // Already left, far ahead, made up, and questions, which need answers: none of them move it.
  for (const stage of ["welcome", "survey", "nowhere", "before"]) {
    await continueFrom(t.db, a, stage);
  }
  expect(await stageOf(a)).toBe("before");
  // The other seat hasn't moved at all.
  expect(await stageOf(w.seat("b"))).toBe("welcome");
});

test("ten continues at once move one stage", async () => {
  const w = await world();
  const a = w.seat("a");
  await Promise.all(Array.from({ length: 10 }, () => continueFrom(t.db, a, "welcome")));
  expect(await stageOf(a)).toBe("before");
  expect(await entered(a)).toEqual(["welcome", "before"]);
});

test.each([
  ["a required answer missing", { often: 3 }, ["weather"]],
  ["a scale value out of range", { often: 6, weather: "in" }, ["often"]],
  ["a scale value that isn't whole", { often: 2.5, weather: "in" }, ["often"]],
  ["a choice that wasn't offered", { often: 3, weather: "snow" }, ["weather"]],
  ["an answer to a question that wasn't asked", { ...BEFORE, extra: "x" }, ["extra"]],
  ["two faults", { often: "3", weather: 1 }, ["often", "weather"]],
])(
  "answers with %s are refused, naming the question, and nothing is stored",
  async (_name, values, faults) => {
    const w = await world();
    const a = w.seat("a");
    await continueFrom(t.db, a, "welcome");
    const result = await submitAnswers(
      t.db,
      a,
      "before",
      values as Record<string, string | number>,
    );
    expect(result).toEqual({ ok: false, questions: faults });
    expect(await stageOf(a)).toBe("before");
    expect(await t.db.$count(answers, eq(answers.seatId, a))).toBe(0);
  },
);

async function toAfter(a: string) {
  await continueFrom(t.db, a, "welcome");
  await submitAnswers(t.db, a, "before", BEFORE);
  // Until the timer exists, the chat is left by hand.
  await t.db.update(seats).set({ stageKey: "after" }).where(eq(seats.id, a));
}

test("an optional question can be left out, and blank text counts as left out", async () => {
  const w = await world();
  const a = w.seat("a");
  await toAfter(a);
  expect(await submitAnswers(t.db, a, "after", { enjoy: 7, agreed: "yes", more: "   " })).toEqual({
    ok: true,
  });
  const stored = await t.db.select().from(answers).where(eq(answers.stageKey, "after"));
  expect(
    stored
      .filter((row) => row.seatId === a)
      .map((row) => row.questionKey)
      .sort(),
  ).toEqual(["agreed", "enjoy"]);
});

test("free text over 10,000 characters is refused, and at 10,000 is kept as typed", async () => {
  const w = await world();
  const a = w.seat("a");
  await toAfter(a);
  const base = { enjoy: 1, agreed: "no" };
  expect(await submitAnswers(t.db, a, "after", { ...base, more: "x".repeat(10_001) })).toEqual({
    ok: false,
    questions: ["more"],
  });
  const text = `${"مرحبا 👋 ".repeat(1000)}`.slice(0, 10_000);
  expect(await submitAnswers(t.db, a, "after", { ...base, more: text })).toEqual({ ok: true });
  const [kept] = await t.db
    .select()
    .from(answers)
    .where(and(eq(answers.seatId, a), eq(answers.questionKey, "more")));
  expect(kept?.value).toBe(text);
});

test("a full set of answers is stored once and moves on, however often it's sent", async () => {
  const w = await world();
  const a = w.seat("a");
  await continueFrom(t.db, a, "welcome");
  const results = await Promise.all(
    Array.from({ length: 5 }, () => submitAnswers(t.db, a, "before", BEFORE)),
  );
  expect(results).toEqual(Array.from({ length: 5 }, () => ({ ok: true })));
  expect(await stageOf(a)).toBe("chat");

  // Sent again later, with different answers: the first ones stand.
  expect(await submitAnswers(t.db, a, "before", { often: 1, weather: "out" })).toEqual({
    ok: true,
  });
  const stored = await t.db.select().from(answers).where(eq(answers.seatId, a));
  expect(stored.map((row) => [row.questionKey, row.value]).sort()).toEqual([
    ["often", 3],
    ["weather", "in"],
  ]);
  expect(await entered(a)).toEqual(["welcome", "before", "chat"]);
});

test("the log says which questions were answered, and never what was said", async () => {
  const w = await world();
  const a = w.seat("a");
  await toAfter(a);
  const secret = "a-thing-only-the-participant-wrote";
  await submitAnswers(t.db, a, "after", { enjoy: 4, agreed: "unsure", more: secret });
  const logged = await t.db.select().from(events).where(eq(events.seatId, a));
  const submitted = logged.filter((event) => event.type === "answers.submitted");
  expect(submitted.at(-1)?.payload).toEqual({
    stage: "after",
    questions: ["enjoy", "agreed", "more"],
  });
  expect(JSON.stringify(logged)).not.toContain(secret);
});

test("a link's address carries the seat and the world, and leaves the way back to the app", async () => {
  const w = await world();
  const a = w.seat("a");
  await t.db.update(seats).set({ stageKey: "survey" }).where(eq(seats.id, a));
  const { view } = await flowView(t.db, a);
  if (view.kind !== "link") throw new Error("expected a link");
  expect(view.url).toBe(`https://example.org/survey?seat=${a}&world=${w.worldId}&return={return}`);
  expect(view.button).toBe("Open the survey");

  await noteOpened(t.db, a, "survey");
  await noteOpened(t.db, a, "welcome");
  const opened = await t.db
    .select()
    .from(events)
    .where(and(eq(events.seatId, a), eq(events.type, "link.opened")));
  expect(opened.map((event) => event.payload)).toEqual([{ stage: "survey" }]);

  await continueFrom(t.db, a, "survey");
  expect((await flowView(t.db, a)).view).toMatchObject({ key: "done", kind: "end", step: 6 });
  // The end is the end.
  await continueFrom(t.db, a, "done");
  expect(await stageOf(a)).toBe("done");
});

test.each([
  ["a NUL character", "before\u0000after"],
  ["half an emoji", "cut here \ud83d"],
])("free text with %s is refused by name, not by the database", async (_name, text) => {
  const w = await world();
  const a = w.seat("a");
  await toAfter(a);
  expect(await submitAnswers(t.db, a, "after", { enjoy: 1, agreed: "no", more: text })).toEqual({
    ok: false,
    questions: ["more"],
  });
});
