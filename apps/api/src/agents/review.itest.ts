import { randomUUID } from "node:crypto";
import {
  activityRuns,
  importStudy,
  launchStudy,
  messages,
  modelCalls,
  participants,
  seats,
  suggestions,
  worlds,
} from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { anthropicProvider } from "@eutropia/models";
import { type StandIn, standInServer } from "@eutropia/models/testing";
import { parseStudy } from "@eutropia/study-files";
import { and, eq, isNotNull } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "../server.ts";
import {
  connectWithSession,
  type EnteredBody,
  enterByStudy,
  type TestClient,
} from "../test-client.ts";

// What the review of step 6 found about the AI partner, each as a test.

let t: TestDb;
let model: StandIn;
let one: { url: string; close(): Promise<void> };
let two: { url: string; close(): Promise<void> };
const open: TestClient[] = [];

async function startCopy() {
  const server = await startServer({
    port: 0,
    databaseUrl: t.url,
    sweepMs: 100,
    models: { anthropic: anthropicProvider({ apiKey: "test-key", baseUrl: model.url }) },
    agentTiming: { replyAfterMs: 50, msPerChar: 1, minTypingMs: 50, maxTypingMs: 100 },
  });
  return { url: `http://127.0.0.1:${server.port}`, close: server.close };
}

/** A persona with SLOW in it makes the stand-in take three seconds. */
function answer(body: Record<string, unknown>) {
  const slow = JSON.stringify(body.system ?? "").includes("SLOW");
  return { text: "Sure.", ...(slow ? { delayMs: 3000 } : {}) };
}

beforeAll(async () => {
  t = await withTestDb();
  model = await standInServer();
  model.fallback = answer;
  one = await startCopy();
  two = await startCopy();
});
afterEach(() => {
  for (const client of open.splice(0)) client.close();
  model.fallback = answer;
});
afterAll(async () => {
  await one.close();
  await two.close();
  await model.close();
  await t.close();
});

interface Options {
  /** The seats after a: an AI's seat, or a person's. */
  others?: ("ai" | "person")[];
  start?: "first" | "together";
  persona?: string;
  /** Suggestions for everyone, from a list. */
  suggestions?: boolean;
  fallback?: boolean;
}

async function launched(options: Options = {}) {
  const others = options.others ?? ["ai"];
  const checked = parseStudy({
    name: `review-${randomUUID()}`,
    title: "A study with AIs",
    seats: [
      { key: "a" },
      ...others.map((kind, index) =>
        kind === "ai" ? { key: `s${index}`, agent: "partner" } : { key: `s${index}` },
      ),
    ],
    channels: [{ key: "main" }],
    models: { partner: { provider: "anthropic", model: "claude-sonnet-5-5", effort: "low" } },
    spending: { limitUsd: 5 },
    agents: { partner: { model: "partner", persona: options.persona ?? "You plan days out." } },
    ...(options.suggestions
      ? {
          platform: { features: { suggestions: true } },
          mediators: [{ kind: "suggested-replies", channel: "main", list: ["Yes", "No"] }],
        }
      : {}),
    flow: [
      {
        key: "lobby",
        step: "lobby",
        ...(options.fallback ? { fallback: "agent", agent: "partner" } : {}),
      },
      {
        key: "chat",
        step: "activity",
        channel: "main",
        seconds: 2,
        ...(options.start ? { start: options.start } : {}),
      },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  return { ...version, ...launch };
}

async function arrive(copy: { url: string }, code: string) {
  const entered = await enterByStudy(copy.url, code);
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  const client = await connectWithSession(copy.url, (entered.body as EnteredBody).session);
  open.push(client);
  return client;
}

const runsOf = (launchId: string) =>
  t.db
    .select({ id: activityRuns.id })
    .from(activityRuns)
    .innerJoin(worlds, eq(worlds.id, activityRuns.worldId))
    .where(eq(worlds.launchId, launchId));

async function start(client: TestClient) {
  await vi.waitFor(() => expect(client.flow.view.kind).toBe("told"), { timeout: 3000 });
  client.continueFrom("told");
  await vi.waitFor(() => expect(client.flow.view.kind).toBe("activity"), { timeout: 3000 });
}

/** Messages the AIs of a launch have sent. */
const aiMessages = (launchId: string) =>
  t.db
    .select({ text: messages.text })
    .from(messages)
    .innerJoin(participants, eq(participants.seatId, messages.fromSeatId))
    .where(and(eq(participants.launchId, launchId), isNotNull(participants.agent)));

test("with the default start, the chat's clock doesn't run while the person reads the told page", async () => {
  const l = await launched({ start: "first" });
  const client = await arrive(one, l.code);
  await vi.waitFor(() => expect(client.flow.view.kind).toBe("told"), { timeout: 3000 });
  // Longer than the whole two-second chat.
  await new Promise((resolve) => setTimeout(resolve, 2500));
  expect(await runsOf(l.launchId)).toEqual([]);
  client.continueFrom("told");
  await vi.waitFor(() => expect(client.flow.view.kind).toBe("activity"), { timeout: 3000 });
  expect(client.flow.view).not.toMatchObject({ ending: "finished" });
});

test("the told page says why: a seat the study gives to an AI, or nobody came", async () => {
  const seat = await launched({ start: "together" });
  const first = await arrive(one, seat.code);
  await vi.waitFor(() => expect(first.flow.view).toMatchObject({ kind: "told", why: "seat" }));
});

test("a second message while the AI is answering is answered, once", async () => {
  for (const copies of [[one], [one, two]]) {
    const l = await launched({ start: "together" });
    const client = await arrive(one, l.code);
    await start(client);
    model.fallback = (body) => ({ ...answer(body), delayMs: 600 });
    const before = model.requests.length;
    await client.send("FIRST");
    await new Promise((resolve) => setTimeout(resolve, 250));
    await client.send("SECOND");
    await new Promise((resolve) => setTimeout(resolve, 2500 * copies.length));
    const replies = await aiMessages(l.launchId);
    expect(replies).toHaveLength(1);
    // The reply that was sent knew about both.
    const asked = model.requests.slice(before).map((request) => JSON.stringify(request.body));
    expect(asked.some((body) => body.includes("FIRST") && body.includes("SECOND"))).toBe(true);
    model.fallback = answer;
    client.close();
  }
}, 30_000);

test("two AIs in one world answer the person, not each other", async () => {
  const l = await launched({ others: ["ai", "ai"], start: "together" });
  const client = await arrive(one, l.code);
  await start(client);
  await client.send("Hello, both of you");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(await aiMessages(l.launchId)).toHaveLength(2);
  expect(await t.db.$count(modelCalls, eq(modelCalls.studyId, l.studyId))).toBe(2);
});

test("no suggestions are made for an AI's seat", async () => {
  const l = await launched({ start: "together", suggestions: true });
  const client = await arrive(one, l.code);
  await start(client);
  await client.send("Anything");
  await client.waitForItems(1, 3000, "s0");
  await new Promise((resolve) => setTimeout(resolve, 300));
  const [ai] = await t.db
    .select({ seatId: participants.seatId })
    .from(participants)
    .where(and(eq(participants.launchId, l.launchId), isNotNull(participants.agent)));
  expect(await t.db.$count(suggestions, eq(suggestions.seatId, ai?.seatId ?? ""))).toBe(0);
  // The person still gets theirs.
  const [person] = await t.db
    .select({ seatId: seats.id })
    .from(seats)
    .innerJoin(worlds, eq(worlds.id, seats.worldId))
    .where(and(eq(worlds.launchId, l.launchId), eq(seats.key, "a")));
  expect(await t.db.$count(suggestions, eq(suggestions.seatId, person?.seatId ?? ""))).toBe(1);
});
