import path from "node:path";
import { cells, type FlowView, type StudyDefinition } from "@eutropia/core";
import {
  answers,
  createWorld,
  events,
  heldItems,
  importStudy,
  launches,
  launchStudy,
  participants,
  rounds,
  seats,
} from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { monitor } from "../admin/monitor.ts";
import { continueFrom, submitAnswers, type Values } from "./advance.ts";
import { flowView } from "./view.ts";

const examples = path.resolve(import.meta.dirname, "../../../../studies/examples");

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

const EMPTY = "Your partner didn't leave you anything.";
const NOTE_LABEL = "Round {round}: a note from your partner";
const REQUEST_LABEL = "Round {round}: your partner asked to change something";
const REACHED = "You reached the goal. How did you expect the points to be shared?";
const MISSED = "You didn't reach the goal. How did you expect the points to be shared?";

/**
 * The map-task example as it's frozen, with each round's `judge` questions replaced by a scale, a
 * note, a request and an expected split of this test's own. The note and a "yes" request are held
 * for the partner until `back`, a held stage after the debrief, in place of the example's own
 * holds. The example's word list withholds notes.
 */
async function study(): Promise<StudyDefinition> {
  const loaded = await loadStudy(path.join(examples, "map-task"));
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const flow = loaded.study.flow.flatMap((stage): unknown[] => {
    if (stage.step === "questions" && stage.key.startsWith("judge-")) {
      return [
        {
          ...stage,
          questions: [
            { key: "clear", kind: "scale", text: "How clear was your partner?", min: 1, max: 7 },
            { key: "note", kind: "text", text: "A note for your partner", optional: true },
            {
              key: "request",
              kind: "choice",
              text: "Ask your partner to change something?",
              options: [
                { key: "yes", text: "Yes" },
                { key: "no", text: "No" },
              ],
            },
            {
              key: "expected",
              kind: "split",
              text: { reached: REACHED, missed: MISSED },
              rows: [
                { key: "me", text: "Me" },
                { key: "partner", text: "My partner" },
              ],
              total: 100,
              step: 5,
              optional: true,
            },
          ],
          holds: [
            { question: "request", until: "back", label: REQUEST_LABEL, when: ["yes"] },
            { question: "note", until: "back", label: NOTE_LABEL },
          ],
        },
      ];
    }
    if (stage.key === "debrief") {
      return [stage, { key: "back", step: "held", title: "From your partner", empty: EMPTY }];
    }
    return [stage];
  });
  const checked = parseStudy({
    ...loaded.study,
    // The money split it pays from is replaced below.
    bonuses: undefined,
    name: `holds-${crypto.randomUUID()}`,
    flow,
    mediators: loaded.study.mediators.map((mediator) =>
      mediator.kind === "filter" ? { ...mediator, notes: "withhold" } : mediator,
    ),
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  return checked.study;
}

let position = 0;

/** A launch of a study, and a world in it whose two seats are each held by a person. */
async function pair(definition?: StudyDefinition) {
  const s = definition ?? (await study());
  const version = await importStudy(t.db, s, await testTeam(t.db));
  const launched = await launchStudy(t.db, { ...version, by: "a test" });
  if (launched.status !== "launched") throw new Error("expected a launch");
  const [cell] = cells(s);
  if (!cell) throw new Error("expected a cell");
  const made = await createWorld(t.db, version.versionId, {
    launchId: launched.launchId,
    position: position++,
    cell,
  });
  const ids = new Map(made.seats.map((seat) => [seat.key, seat.seatId]));
  for (const seatId of ids.values()) {
    await t.db.insert(participants).values({
      launchId: launched.launchId,
      seatId,
      source: "prolific",
      externalId: `pid-${crypto.randomUUID()}`,
    });
  }
  const seat = (key: string) => {
    const id = ids.get(key);
    if (!id) throw new Error(`No seat ${key}.`);
    return id;
  };
  return { launchId: launched.launchId, worldId: made.worldId, seat, study: s };
}

/** Puts a seat on a stage by hand, as if it had come through the stages before. */
async function putAt(seatId: string, stageKey: string) {
  await t.db.update(seats).set({ stageKey }).where(eq(seats.id, seatId));
}

const judged = (values: Values): Values => ({ clear: 5, ...values });

async function viewOf(seatId: string): Promise<FlowView> {
  return (await flowView(t.db, seatId)).view;
}

async function heldPage(seatId: string) {
  await putAt(seatId, "back");
  const view = await viewOf(seatId);
  if (view.kind !== "held") throw new Error(`expected the held page, on ${view.kind}`);
  return view;
}

const heldOf = (worldId: string) =>
  t.db.select().from(heldItems).where(eq(heldItems.worldId, worldId));

test.each([
  ["a sum one short of the total", { me: 50, partner: 45 }],
  ["a sum one step over the total", { me: 55, partner: 50 }],
  ["a fraction", { me: 52.5, partner: 47.5 }],
  ["a value off the step", { me: 51, partner: 49 }],
  ["a missing row", { me: 100 }],
  ["a negative", { me: 105, partner: -5 }],
  ["a row that wasn't offered", { me: 50, partner: 50, other: 0 }],
  ["words instead of rows", "half"],
])("a split with %s is refused, naming it, and nothing is stored", async (_name, expected) => {
  const p = await pair();
  const a = p.seat("a");
  await putAt(a, "judge-1");
  const result = await submitAnswers(
    t.db,
    a,
    "judge-1",
    judged({ request: "no", expected: expected as Values[string] }),
  );
  expect(result).toEqual({ ok: false, questions: ["expected"] });
  expect(await t.db.$count(answers, eq(answers.seatId, a))).toBe(0);
  expect(await heldOf(p.worldId)).toEqual([]);
  expect((await viewOf(a)).key).toBe("judge-1");
});

test("a split that shares out the total in steps is stored as given", async () => {
  const p = await pair();
  const a = p.seat("a");
  await putAt(a, "judge-1");
  expect(
    await submitAnswers(
      t.db,
      a,
      "judge-1",
      judged({ request: "no", expected: { me: 60, partner: 40 } }),
    ),
  ).toEqual({ ok: true });
  const [stored] = await t.db
    .select()
    .from(answers)
    .where(and(eq(answers.seatId, a), eq(answers.questionKey, "expected")));
  expect(stored?.value).toEqual({ me: 60, partner: 40 });
});

test("a note and a yes are held for the partner, labelled with the round, and the writer is held nothing", async () => {
  const p = await pair();
  const [a, b] = [p.seat("a"), p.seat("b")];
  for (const seat of [a, b]) await putAt(seat, "judge-1");
  expect(
    await submitAnswers(
      t.db,
      a,
      "judge-1",
      judged({ note: "Say left before right, please.", request: "yes" }),
    ),
  ).toEqual({ ok: true });
  expect(await submitAnswers(t.db, b, "judge-1", judged({ request: "no" }))).toEqual({ ok: true });

  // Both are later past the debrief.
  const bPage = await heldPage(b);
  expect(bPage).toMatchObject({ title: "From your partner", empty: EMPTY });
  // In the order the stage asks the questions: the note, then the request.
  expect(bPage.items).toEqual([
    {
      round: 1,
      label: "Round 1: a note from your partner",
      text: "Say left before right, please.",
    },
    { round: 1, label: "Round 1: your partner asked to change something", text: null },
  ]);
  const aPage = await heldPage(a);
  expect(aPage).toMatchObject({ empty: EMPTY, items: [] });

  const rows = await heldOf(p.worldId);
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row).toMatchObject({
      fromSeatId: a,
      toSeatId: b,
      stageKey: "judge-1",
      untilStageKey: "back",
      round: 1,
      screen: null,
    });
  }
  // Each is recorded, and the log never has the words.
  const made = await t.db
    .select()
    .from(events)
    .where(and(eq(events.worldId, p.worldId), eq(events.type, "held.made")));
  const payloads = made.map((event) => event.payload as { question: string });
  expect(payloads.sort((x, y) => (x.question < y.question ? -1 : 1))).toEqual(
    [...rows]
      .sort((x, y) => (x.questionKey < y.questionKey ? -1 : 1))
      .map((row) => ({
        heldId: row.id,
        stage: "judge-1",
        question: row.questionKey,
        toSeat: b,
        screen: null,
      })),
  );
  expect(JSON.stringify(made)).not.toContain("left before right");
});

test("held items come in round order, then in the stage's order of questions", async () => {
  const p = await pair();
  const [a, b] = [p.seat("a"), p.seat("b")];
  for (const round of [2, 1]) {
    await putAt(a, `judge-${round}`);
    await submitAnswers(
      t.db,
      a,
      `judge-${round}`,
      judged({ note: `About round ${round}`, request: "yes" }),
    );
  }
  expect((await heldPage(b)).items.map((item) => item.label)).toEqual([
    "Round 1: a note from your partner",
    "Round 1: your partner asked to change something",
    "Round 2: a note from your partner",
    "Round 2: your partner asked to change something",
  ]);
});

test("a note with a listed word is withheld: kept, listed on the monitor, and shown to nobody", async () => {
  const p = await pair();
  const [a, b] = [p.seat("a"), p.seat("b")];
  for (const seat of [a, b]) await putAt(seat, "judge-1");
  const words = "You were an IDIOT, honestly.";
  await submitAnswers(t.db, a, "judge-1", judged({ note: words, request: "yes" }));
  await submitAnswers(t.db, b, "judge-1", judged({ note: "Thanks!", request: "no" }));

  // The partner sees the request, and not the note.
  expect((await heldPage(b)).items).toEqual([
    { round: 1, label: "Round 1: your partner asked to change something", text: null },
  ]);
  // The writer sees only what the partner left, and nothing about their own note.
  const aFlow = await (async () => {
    await putAt(a, "back");
    return flowView(t.db, a);
  })();
  expect(aFlow.view).toMatchObject({
    items: [{ round: 1, label: "Round 1: a note from your partner", text: "Thanks!" }],
  });
  expect(JSON.stringify(aFlow)).not.toMatch(/withh|idiot|flag/i);

  // It's stored, as withheld, with what matched.
  const [kept] = await t.db
    .select()
    .from(heldItems)
    .where(and(eq(heldItems.fromSeatId, a), eq(heldItems.questionKey, "note")));
  expect(kept).toMatchObject({ screen: "withheld", matched: ["idiot"], toSeatId: b });
  // The log says it was withheld, and nothing of its words.
  const logged = await t.db.select().from(events).where(eq(events.worldId, p.worldId));
  expect(JSON.stringify(logged)).not.toMatch(/idiot|honestly/i);
  expect(
    logged.find(
      (event) =>
        event.type === "held.made" && (event.payload as { heldId: string }).heldId === kept?.id,
    )?.payload,
  ).toMatchObject({ screen: "withheld" });

  // The monitor lists it for review, with its words, and not the clean note.
  const [launch] = await t.db.select().from(launches).where(eq(launches.id, p.launchId));
  if (!launch) throw new Error("expected the launch");
  const now = await monitor(t.db, launch, p.study.name);
  expect(now.heldNotes).toEqual([
    {
      // The held item's id, so two notes can't be mistaken for one.
      id: kept?.id,
      at: expect.any(String),
      world: expect.any(Number),
      seat: "a",
      round: 1,
      stage: "judge-1",
      text: words,
      matched: ["idiot"],
      action: "withhold",
    },
  ]);
});

test("both seats submitting at once each hold their note once, for the other", async () => {
  const p = await pair();
  const [a, b] = [p.seat("a"), p.seat("b")];
  for (const seat of [a, b]) await putAt(seat, "judge-1");
  const results = await Promise.all([
    submitAnswers(t.db, a, "judge-1", judged({ note: "From a", request: "no" })),
    submitAnswers(t.db, b, "judge-1", judged({ note: "From b", request: "yes" })),
    submitAnswers(t.db, a, "judge-1", judged({ note: "From a", request: "no" })),
    submitAnswers(t.db, b, "judge-1", judged({ note: "From b", request: "yes" })),
  ]);
  expect(results).toEqual(Array.from({ length: 4 }, () => ({ ok: true })));
  const rows = await heldOf(p.worldId);
  expect(
    rows
      .map((row) => [
        row.fromSeatId === a ? "a" : "b",
        row.questionKey,
        row.toSeatId === a ? "a" : "b",
      ])
      .sort(),
  ).toEqual([
    ["a", "note", "b"],
    ["b", "note", "a"],
    ["b", "request", "a"],
  ]);
});

test("a seat already on its held page is shown what its partner holds for it as it's made", async () => {
  const p = await pair();
  const [a, b] = [p.seat("a"), p.seat("b")];
  await putAt(a, "back");
  await putAt(b, "judge-4");
  const before = await flowView(t.db, a);
  expect(before.view).toMatchObject({ kind: "held", items: [] });

  await submitAnswers(t.db, b, "judge-4", judged({ note: "Good game.", request: "no" }));
  const after = await flowView(t.db, a);
  expect(after.version).toBeGreaterThan(before.version);
  expect(after.view).toMatchObject({
    items: [{ round: 4, label: "Round 4: a note from your partner", text: "Good game." }],
  });
});

test("nothing is held for a seat an AI holds, and an AI passes a held page by itself", async () => {
  const p = await pair();
  const [a, b] = [p.seat("a"), p.seat("b")];
  await t.db.update(participants).set({ agent: "partner" }).where(eq(participants.seatId, b));
  await putAt(a, "judge-1");
  await submitAnswers(t.db, a, "judge-1", judged({ note: "Hello?", request: "yes" }));
  expect(await heldOf(p.worldId)).toEqual([]);

  await putAt(b, "debrief");
  await continueFrom(t.db, b, "debrief");
  expect((await viewOf(b)).key).toBe("done");
});

test("the expected split reads the missed wording after a missed round, and the reached one after a reached round", async () => {
  const p = await pair();
  const a = p.seat("a");
  const textOf = async () => {
    const view = await viewOf(a);
    if (view.kind !== "questions") throw new Error(`expected questions, on ${view.kind}`);
    return view.questions.find((question) => question.key === "expected")?.text;
  };
  for (const [number, reached] of [
    [1, false],
    [2, true],
  ] as const) {
    await t.db.insert(rounds).values({
      worldId: p.worldId,
      stageKey: `round-${number}`,
      number,
      map: "m",
      roles: {},
      reached,
    });
  }
  await putAt(a, "judge-1");
  expect(await textOf()).toBe(MISSED);
  await putAt(a, "judge-2");
  expect(await textOf()).toBe(REACHED);
  // A round not scored yet claims nothing.
  await putAt(a, "judge-3");
  expect(await textOf()).toBe(MISSED);
});

test("a frozen version from before this step validates and stores its answers as before, and holds nothing", async () => {
  const { readFile } = await import("node:fs/promises");
  const frozen = JSON.parse(
    await readFile(
      path.resolve(
        import.meta.dirname,
        "../../../../packages/study-files/src/fixtures/day-out.json",
      ),
      "utf8",
    ),
  ) as StudyDefinition;
  const p = await pair({ ...frozen, name: `frozen-${crypto.randomUUID()}` });
  const a = p.seat("a");
  await putAt(a, "after");
  expect(
    await submitAnswers(t.db, a, "after", { enjoy: 6, agreed: "yes", more: "x".repeat(10_001) }),
  ).toEqual({ ok: false, questions: ["more"] });
  expect(
    await submitAnswers(t.db, a, "after", { enjoy: 6, agreed: "yes", more: "A good day." }),
  ).toEqual({ ok: true });
  const stored = await t.db.select().from(answers).where(eq(answers.seatId, a));
  expect(stored.map((row) => [row.questionKey, row.value]).sort()).toEqual([
    ["agreed", "yes"],
    ["enjoy", 6],
    ["more", "A good day."],
  ]);
  expect(await heldOf(p.worldId)).toEqual([]);
});
