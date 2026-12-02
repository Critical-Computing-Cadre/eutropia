import { randomUUID } from "node:crypto";
import path from "node:path";
import { createWorld, events, importStudy, messages, modelCalls, suggestions } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { anthropicProvider } from "@eutropia/models";
import { type StandIn, standInServer } from "@eutropia/models/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "../server.ts";
import { connect, type TestClient } from "../test-client.ts";

let t: TestDb;
let model: StandIn;
let one: { url: string; close(): Promise<void> };
let two: { url: string; close(): Promise<void> };
const open: TestClient[] = [];
const said: string[] = [];

const FROM_MODEL = ["Model one", "Model two", "Model three"];
const FROM_LIST = ["List one", "List two", "List three", "List four"];

async function startCopy() {
  const server = await startServer({
    port: 0,
    databaseUrl: t.url,
    sweepMs: 100,
    models: { anthropic: anthropicProvider({ apiKey: "test-key", baseUrl: model.url }) },
  });
  return { url: `http://127.0.0.1:${server.port}`, close: server.close };
}

beforeAll(async () => {
  for (const method of ["log", "error", "warn", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
      said.push(parts.map(String).join(" "));
    });
  }
  t = await withTestDb();
  model = await standInServer();
  model.fallback = { text: JSON.stringify({ replies: FROM_MODEL }) };
  one = await startCopy();
  two = await startCopy();
});
afterEach(() => {
  for (const client of open.splice(0)) client.close();
  model.fallback = { text: JSON.stringify({ replies: FROM_MODEL }) };
});
afterAll(async () => {
  await one.close();
  await two.close();
  await model.close();
  await t.close();
});

/** Two seats in an open chat. Seat a has suggestions; seat b doesn't. */
async function world(options: { limitUsd?: number; list?: string[]; withModel?: boolean } = {}) {
  const checked = parseStudy({
    name: `suggest-${randomUUID()}`,
    title: "Suggestions",
    seats: [{ key: "a", features: { suggestions: true } }, { key: "b" }],
    channels: [{ key: "main" }],
    models: { suggest: { provider: "anthropic", model: "claude-haiku-5-5", effort: "low" } },
    spending: { limitUsd: options.limitUsd ?? 5 },
    mediators: [
      {
        kind: "suggested-replies",
        channel: "main",
        ...(options.withModel === false ? {} : { model: "suggest" }),
        list: options.list ?? FROM_LIST,
        count: 3,
        budgetMs: 1000,
      },
    ],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const made = await createWorld(t.db, version.versionId);
  const link = (key: string) => made.seats.find((seat) => seat.key === key)?.token ?? "";
  const seatId = (key: string) => made.seats.find((seat) => seat.key === key)?.seatId ?? "";
  const a = await connect(one.url, link("a"));
  const b = await connect(two.url, link("b"));
  open.push(a, b);
  return { ...version, worldId: made.worldId, a, b, seatId, link };
}

type Offered = { type: "suggestions"; id: string; items: string[] };
const offeredTo = (client: TestClient) =>
  client.others.filter((message): message is Offered => message.type === "suggestions");
const newest = (client: TestClient) =>
  vi.waitFor(
    () => {
      const last = offeredTo(client).at(-1);
      if (!last) throw new Error("no suggestions yet");
      return last;
    },
    { timeout: 4000 },
  );
const callsOf = (studyId: string) =>
  t.db.select().from(modelCalls).where(eq(modelCalls.studyId, studyId));

test("a message brings suggestions from the model to the seat that has them, and only to it", async () => {
  const w = await world();
  await w.b.send("Lunch first, or the museum?");
  const set = await newest(w.a);
  expect(set.items).toEqual(FROM_MODEL);
  const [row] = await t.db.select().from(suggestions).where(eq(suggestions.id, set.id));
  expect(row).toMatchObject({ seatId: w.seatId("a"), source: "model", items: FROM_MODEL });
  expect(row?.callId).not.toBeNull();
  // What the model was asked holds the conversation, from a's side.
  const sent = model.requests.at(-1)?.body as { messages: { content: string }[] };
  expect(JSON.stringify(sent.messages)).toContain("Lunch first, or the museum?");

  // b has none, now or after a's reply. a's own message brings a none either.
  await w.a.send("The museum");
  await w.b.waitForItems(2, 2000);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(offeredTo(w.b)).toEqual([]);
  expect(w.b.frames.join("\n")).not.toContain("Model one");
  expect(offeredTo(w.a)).toHaveLength(1);
  const logged = await t.db.select().from(events).where(eq(events.type, "suggestions.offered"));
  expect(logged.map((event) => event.payload)).toContainEqual({
    suggestionId: set.id,
    source: "model",
    count: 3,
  });
});

test("a slow model is passed over for the list, inside the budget", async () => {
  const w = await world();
  model.fallback = { text: JSON.stringify({ replies: FROM_MODEL }), delayMs: 3000 };
  const started = Date.now();
  await w.b.send("Hello?");
  const set = await newest(w.a);
  expect(Date.now() - started).toBeLessThan(2500);
  expect(set.items).toEqual(FROM_LIST.slice(0, 3));
  const [call] = await callsOf(w.studyId);
  expect(call?.status).toBe("late");
});

test("a failed or malformed answer is passed over for the list, and recorded", async () => {
  const w = await world();
  model.fallback = { text: "", status: 500 };
  await w.b.send("First");
  expect((await newest(w.a)).items).toEqual(FROM_LIST.slice(0, 3));
  model.fallback = { text: "not json" };
  await w.b.send("Second");
  await vi.waitFor(() => expect(offeredTo(w.a)).toHaveLength(2), { timeout: 4000 });
  const statuses = (await callsOf(w.studyId)).map((call) => `${call.status}:${call.reason}`);
  expect(statuses.toSorted()).toEqual(
    ["failed:InternalServerError", "failed:malformed"].toSorted(),
  );
});

test("with no model, suggestions come from the list, and nothing is called", async () => {
  const w = await world({ withModel: false });
  const before = model.requests.length;
  await w.b.send("Hi");
  expect((await newest(w.a)).items).toEqual(FROM_LIST.slice(0, 3));
  expect(model.requests.length).toBe(before);
});

test("one delivery, two server copies: one call to the model, one set of suggestions", async () => {
  const w = await world();
  const before = model.requests.length;
  await w.b.send("Just once");
  await newest(w.a);
  await new Promise((resolve) => setTimeout(resolve, 700));
  expect(model.requests.length - before).toBe(1);
  expect(await t.db.$count(suggestions, eq(suggestions.seatId, w.seatId("a")))).toBe(1);
  expect(offeredTo(w.a)).toHaveLength(1);
});

test("sending a suggestion records which one, and whether it was changed", async () => {
  const w = await world();
  await w.b.send("Where?");
  const set = await newest(w.a);
  const send = (text: string, index: number) => {
    const clientId = randomUUID();
    w.a.sendRaw({
      type: "send",
      channel: "main",
      clientId,
      text,
      suggestion: { id: set.id, index },
    });
    return clientId;
  };
  const asIs = send("Model two", 1);
  const changed = send("Model three, but later", 2);
  await w.b.waitForItems(3, 3000);
  const sent = await t.db
    .select()
    .from(messages)
    .where(eq(messages.fromSeatId, w.seatId("a")));
  const byClient = (clientId: string) => sent.find((message) => message.clientId === clientId);
  expect(byClient(asIs)).toMatchObject({ suggestionId: set.id, suggestionIndex: 1 });
  expect(byClient(changed)).toMatchObject({ suggestionId: set.id, suggestionIndex: 2 });
  const used = (await t.db.select().from(events).where(eq(events.type, "suggestion.used"))).map(
    (event) => event.payload,
  );
  expect(used).toContainEqual({ suggestionId: set.id, index: 1, changed: false });
  expect(used).toContainEqual({ suggestionId: set.id, index: 2, changed: true });
  // Nothing of the words in the log.
  expect(JSON.stringify(used)).not.toContain("later");
});

test("a suggestion that isn't this seat's is never linked to its message", async () => {
  const w = await world();
  const clientId = randomUUID();
  w.b.sendRaw({
    type: "send",
    channel: "main",
    clientId,
    text: "Mine",
    suggestion: { id: randomUUID(), index: 0 },
  });
  await w.a.waitForItems(1, 2000);
  const [sent] = await t.db.select().from(messages).where(eq(messages.clientId, clientId));
  expect(sent).toMatchObject({ suggestionId: null, suggestionIndex: null });
});

test("a study at its spending limit gets the list, and no call is made", async () => {
  const w = await world({ limitUsd: 0.01 });
  await t.db.insert(modelCalls).values({
    purpose: "suggest",
    studyId: w.studyId,
    provider: "anthropic",
    modelAsked: "claude-haiku-5-5",
    settings: {},
    input: {},
    status: "ok",
    ms: 1,
    costUsd: "0.02",
  });
  const before = model.requests.length;
  await w.b.send("Anything?");
  expect((await newest(w.a)).items).toEqual(FROM_LIST.slice(0, 3));
  expect(model.requests.length).toBe(before);
  const statuses = (await callsOf(w.studyId)).map((call) => call.status);
  expect(statuses).toContain("over-budget");
});

test("someone who reconnects is given the newest set again", async () => {
  const w = await world();
  await w.b.send("Before the reload");
  const set = await newest(w.a);
  const again = await connect(one.url, w.link("a"));
  open.push(again);
  const offered = await newest(again);
  expect(offered).toEqual(set);
});

test("in smart-replies, whose channel has no states, labels and suggestions are as before", async () => {
  const loaded = await loadStudy(
    path.resolve(import.meta.dirname, "../../../../studies/examples/smart-replies"),
  );
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const checked = parseStudy({ ...loaded.study, name: `smart-replies-${randomUUID()}` });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  // The first cell, "one": suggestions for seat a only.
  const made = await createWorld(t.db, version.versionId);
  const link = (key: string) => made.seats.find((seat) => seat.key === key)?.token ?? "";
  const a = await connect(one.url, link("a"));
  const b = await connect(two.url, link("b"));
  open.push(a, b);
  for (const client of [a, b]) {
    await client.waitForStage("consent", 4000);
    client.continueFrom("consent");
  }
  await vi.waitFor(() => expect(b.flow.view.kind).toBe("activity"), { timeout: 4000 });
  await b.send("Lunch first?");
  expect((await newest(a)).items).toEqual(FROM_MODEL);
  const [delivered] = await a.waitForItems(1, 4000);
  // The channel has no label of its own, so neither has the message.
  expect(delivered?.delivery.label).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(offeredTo(b)).toEqual([]);
});

test("no one's words reach the event log or the console", async () => {
  const logged = JSON.stringify(await t.db.select().from(events));
  for (const words of ["museum", "Model one", "List one"]) {
    expect(logged).not.toContain(words);
    expect(said.join("\n")).not.toContain(words);
  }
  const [row] = await t.db.execute<{ n: number }>(sql`select count(*)::int as n from model_jobs`);
  expect(row?.n).toBeGreaterThan(0);
});
