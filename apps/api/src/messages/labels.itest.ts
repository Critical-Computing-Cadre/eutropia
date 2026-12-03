import path from "node:path";
import type { ServerMessage, StudyDefinition } from "@eutropia/core";
import { createWorld, deliveries, importStudy, messages, rounds, suggestions } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "../server.ts";
import { connect, type TestClient } from "../test-client.ts";
import { withNoDelay } from "../test-studies.ts";

const examples = path.resolve(import.meta.dirname, "../../../../studies/examples");
const REWRITER = "Spell-checked and passed through the AI rewriter";
const PLAIN = "Spell-checked by AI";

let t: TestDb;
let one: { url: string; close(): Promise<void> };
let two: { url: string; close(): Promise<void> };
const open: TestClient[] = [];

async function startCopy() {
  const server = await startServer({ port: 0, databaseUrl: t.url, sweepMs: 100 });
  return { url: `http://127.0.0.1:${server.port}`, close: server.close };
}

beforeAll(async () => {
  t = await withTestDb();
  one = await startCopy();
  two = await startCopy();
});
afterEach(() => {
  for (const client of open.splice(0)) client.close();
});
afterAll(async () => {
  await one.close();
  await two.close();
  await t.close();
});

type Level = NonNullable<StudyDefinition["design"]>["factors"][number]["levels"][number];

/**
 * The map-task example with nothing between its rounds, and no delay on messages, in one cell.
 * `change` can alter the study before it's checked: a level, say, or the mediators.
 */
async function mapWorld(cell: string, change: (study: StudyDefinition) => void = () => {}) {
  const loaded = await loadStudy(path.join(examples, "map-task"));
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const study = structuredClone(withNoDelay(loaded.study));
  study.name = `map-task-${crypto.randomUUID()}`;
  // Rounds one after another, with no pages, tellings, checks or questions between them.
  study.flow = study.flow.filter(
    (stage) =>
      !["telling", "check", "questions", "score"].includes(stage.step) &&
      !["partner", "privacy"].includes(stage.key),
  );
  // The questions the study's ending and replacement name are gone, so those settings go too.
  study.dropout.others = "end";
  delete study.reports;
  delete study.replace;
  delete study.bonuses;
  for (const factor of study.design?.factors ?? []) {
    for (const level of factor.levels) delete level.complete;
  }
  change(study);
  const checked = parseStudy(study);
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const made = await createWorld(t.db, version.versionId, { cell: { key: cell, levels: {} } });
  const link = (key: string) => made.seats.find((seat) => seat.key === key)?.token ?? "";
  const a = await connect(one.url, link("a"));
  const b = await connect(two.url, link("b"));
  open.push(a, b);
  const w = { worldId: made.worldId, a, b, link };
  for (const client of [a, b]) {
    await client.waitForStage("consent", 5000);
    client.continueFrom("consent");
  }
  await inRound(w, "round-0");
  return w;
}

type World = Awaited<ReturnType<typeof mapWorld>>;

const activity = (client: TestClient) => {
  const { view } = client.flow;
  if (view.kind !== "activity") throw new Error(`expected an activity, on ${view.kind}`);
  return view;
};

async function inRound(w: { a: TestClient; b: TestClient }, key: string) {
  for (const client of [w.a, w.b]) {
    await client.waitForStage(key, 5000);
    await vi.waitFor(() => expect(client.flow.view.kind).toBe("activity"));
  }
}

/** Ends each round from the one they're in to `key`, by the follower's Finish. */
async function toRound(w: World, key: string) {
  for (;;) {
    const now = w.a.flow.view.key;
    if (now === key) return;
    const finisher = activity(w.a).task?.canFinish ? w.a : w.b;
    finisher.finish(now);
    const next = Number(now.replace("round-", "")) + 1;
    await inRound(w, `round-${next}`);
  }
}

/** A seat's level in the design, to change. */
function levelOf(study: StudyDefinition, key: string): Level {
  const level = study.design?.factors[0]?.levels.find((candidate) => candidate.key === key);
  if (!level) throw new Error(`expected the level ${key}`);
  return level;
}

/** Sends from a, and waits for both copies. Returns the label on a's and on b's. */
async function labelsOf(w: World, text: string) {
  const { messageId } = await w.a.send(text);
  const mine = await vi.waitFor(() => {
    const found = w.a.items.find((item) => item.delivery.messageId === messageId);
    if (!found) throw new Error("not yet");
    return found;
  });
  const theirs = await vi.waitFor(() => {
    const found = w.b.items.find((item) => item.delivery.messageId === messageId);
    if (!found) throw new Error("not yet");
    return found;
  });
  return { messageId, a: mine.delivery.label, b: theirs.delivery.label };
}

const roundRow = async (worldId: string, stage: string) => {
  const [row] = await t.db
    .select()
    .from(rounds)
    .where(and(eq(rounds.worldId, worldId), eq(rounds.stageKey, stage)));
  return row;
};

const typingFrom = (client: TestClient) =>
  client.others.filter((message) => message.type === "typing" && message.on).length;
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

test("a message is labelled by its round's state, the same on both sides", async () => {
  const w = await mapWorld("a-1");
  await toRound(w, "round-2");
  const inTwo = await labelsOf(w, "Head for the barn.");
  expect(inTwo).toMatchObject({ a: REWRITER, b: REWRITER });

  await toRound(w, "round-3");
  const inThree = await labelsOf(w, "Now the river.");
  expect(inThree).toMatchObject({ a: PLAIN, b: PLAIN });
  const stored = await t.db
    .select({ label: deliveries.label })
    .from(deliveries)
    .where(eq(deliveries.messageId, inThree.messageId));
  expect(stored.map((row) => row.label)).toEqual([PLAIN, PLAIN]);
});

test("each round's row says its state", async () => {
  const w = await mapWorld("a-1");
  await toRound(w, "round-3");
  expect((await roundRow(w.worldId, "round-0"))?.state).toBe("rewriter");
  expect((await roundRow(w.worldId, "round-1"))?.state).toBe("rewriter");
  expect((await roundRow(w.worldId, "round-3"))?.state).toBe("plain");
});

test("a seat with labels off in a round gets none in that round, and its partner still does", async () => {
  const w = await mapWorld("a-1", (study) => {
    const round = levelOf(study, "a-1").rounds["3"];
    if (!round) throw new Error("expected round 3");
    round.seats = { b: { features: { messageLabels: false } } };
  });
  await toRound(w, "round-2");
  expect(await labelsOf(w, "Past the well.")).toMatchObject({ a: REWRITER, b: REWRITER });
  expect(activity(w.b).features.messageLabels).toBe(true);

  await toRound(w, "round-3");
  expect(activity(w.b).features.messageLabels).toBe(false);
  expect(activity(w.a).features.messageLabels).toBe(true);
  expect(await labelsOf(w, "Then left.")).toMatchObject({ a: PLAIN, b: null });
  // b sending changes nothing: labels are the receiver's to see.
  const { messageId } = await w.b.send("Which left?");
  const both = await vi.waitFor(async () => {
    const rows = await t.db
      .select({ to: deliveries.toSeatId, label: deliveries.label })
      .from(deliveries)
      .where(eq(deliveries.messageId, messageId));
    if (rows.length < 2) throw new Error("not yet");
    return rows;
  });
  expect(both.map((row) => row.label).toSorted()).toEqual([PLAIN, null].toSorted());
});

test("a seat with typing off in a round is told of none in that round", async () => {
  const w = await mapWorld("a-1", (study) => {
    const round = levelOf(study, "a-1").rounds["3"];
    if (!round) throw new Error("expected round 3");
    round.seats = { b: { features: { typingIndicator: false } } };
  });
  await toRound(w, "round-2");
  w.a.typing(true);
  await w.b.waitForOther((message) => message.type === "typing" && message.on, 3000);
  w.a.typing(false);
  await w.b.waitForOther((message) => message.type === "typing" && !message.on, 3000);
  const before = typingFrom(w.b);
  const told = w.b.others.length;

  await toRound(w, "round-3");
  expect(activity(w.b).features.typingIndicator).toBe(false);
  w.a.typing(true);
  // b still tells a, whose typing indicator is on.
  w.b.typing(true);
  await w.a.waitForOther((message) => message.type === "typing" && message.on, 3000);
  await settle();
  expect(typingFrom(w.b)).toBe(before);
  expect(
    w.b.others.slice(told).filter((message: ServerMessage) => message.type === "typing"),
  ).toEqual([]);
});

test("someone who reconnects in a round is given the seat's own features, and the round's in the view", async () => {
  const w = await mapWorld("a-1", (study) => {
    const round = levelOf(study, "a-1").rounds["3"];
    if (!round) throw new Error("expected round 3");
    round.seats = { b: { features: { typingIndicator: false } } };
  });
  await toRound(w, "round-3");
  w.b.close();
  const again = await connect(one.url, w.link("b"));
  open.push(again);
  await inRound({ a: w.a, b: again }, "round-3");
  // `ready` carries the seat's own, which the app uses on every other page; the round's are in
  // the activity view.
  expect(again.features.typingIndicator).toBe(true);
  expect(activity(again).features.typingIndicator).toBe(false);

  // And the round's are still what this connection is held to: it's told of no typing, while
  // a, whose indicator is on, is told of b's.
  w.a.typing(true);
  again.typing(true);
  await w.a.waitForOther((message) => message.type === "typing" && message.on, 3000);
  await settle();
  expect(again.others.filter((message: ServerMessage) => message.type === "typing")).toEqual([]);
});

test("a message sent for a round that has ended is refused, and nothing is stored", async () => {
  const w = await mapWorld("a-1");
  await toRound(w, "round-2");
  const clientId = crypto.randomUUID();
  w.a.sendRaw({ type: "send", channel: "main", clientId, text: "Too late", stage: "round-1" });
  await w.a.waitForOther(
    (message) =>
      message.type === "error" && message.code === "closed" && message.clientId === clientId,
    3000,
  );
  expect(await t.db.select().from(messages).where(eq(messages.clientId, clientId))).toEqual([]);

  // Sent for the round it's in, it's taken and kept with that round.
  const { messageId } = await w.a.send("Right on time", undefined, "round-2");
  const [kept] = await t.db.select().from(messages).where(eq(messages.id, messageId));
  expect(kept?.stageKey).toBe("round-2");
});

test("a message sent without a stage is kept with the round its sender is in", async () => {
  const w = await mapWorld("a-1");
  await toRound(w, "round-1");
  const { messageId } = await w.a.send("No stage given");
  const [kept] = await t.db.select().from(messages).where(eq(messages.id, messageId));
  expect(kept?.stageKey).toBe("round-1");
  expect((await labelsOf(w, "And again")).b).toBe(REWRITER);
});

test("the suggestions mediator runs only in a state that lists it", async () => {
  const withSuggestions = (study: StudyDefinition) => {
    study.mediators = [
      ...study.mediators,
      {
        kind: "suggested-replies",
        key: "suggest",
        channel: "main",
        list: ["Yes", "No", "Where?"],
        count: 3,
        budgetMs: 1000,
      },
    ];
    const main = study.channels[0];
    if (!main?.states.rewriter) throw new Error("expected the rewriter state");
    main.states.rewriter.mediators = [...main.states.rewriter.mediators, "suggest"];
    study.platform.features.suggestions = true;
  };
  // In a-1 the practice is in the rewriter state, which lists the mediator.
  const listed = await mapWorld("a-1", withSuggestions);
  await listed.b.send("Start at the barn.");
  await listed.a.waitForOther((message) => message.type === "suggestions", 4000);

  // In c-1 it's plain, which doesn't.
  const unlisted = await mapWorld("c-1", withSuggestions);
  await unlisted.b.send("Start at the barn.");
  await unlisted.a.waitForItems(1, 3000);
  await settle();
  await settle();
  expect(unlisted.a.others.filter((message) => message.type === "suggestions")).toEqual([]);
  const made = await t.db.select().from(suggestions);
  expect(made.filter((row) => row.items.includes("Where?"))).toHaveLength(1);
});

test("a round on a channel without states has no state", async () => {
  const loaded = await loadStudy(path.join(examples, "load-rounds"));
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const checked = parseStudy({ ...loaded.study, name: `load-rounds-${crypto.randomUUID()}` });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const made = await createWorld(t.db, version.versionId);
  const link = (key: string) => made.seats.find((seat) => seat.key === key)?.token ?? "";
  const a = await connect(one.url, link("a"));
  const b = await connect(two.url, link("b"));
  open.push(a, b);
  await inRound({ a, b }, "round-1");
  const row = await roundRow(made.worldId, "round-1");
  expect(row).toBeDefined();
  expect(row?.state).toBeNull();
});
