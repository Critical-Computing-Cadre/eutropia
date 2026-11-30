import { randomUUID } from "node:crypto";
import {
  deliveries,
  events,
  importStudy,
  launchStudy,
  modelCalls,
  participants,
  seats,
  worlds,
} from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { anthropicProvider } from "@eutropia/models";
import { type StandIn, standInServer } from "@eutropia/models/testing";
import { parseStudy } from "@eutropia/study-files";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "../server.ts";
import {
  connectWithSession,
  type EnteredBody,
  enterByStudy,
  type TestClient,
} from "../test-client.ts";

let t: TestDb;
let model: StandIn;
let one: { url: string; close(): Promise<void> };
let two: { url: string; close(): Promise<void> };
const open: TestClient[] = [];
const REPLY = "How about the aquarium first?";

async function startCopy() {
  const server = await startServer({
    port: 0,
    databaseUrl: t.url,
    sweepMs: 100,
    models: { anthropic: anthropicProvider({ apiKey: "test-key", baseUrl: model.url }) },
    agentTiming: { replyAfterMs: 50, msPerChar: 2, minTypingMs: 100, maxTypingMs: 300 },
  });
  return { url: `http://127.0.0.1:${server.port}`, close: server.close };
}

beforeAll(async () => {
  t = await withTestDb();
  model = await standInServer();
  model.fallback = { text: REPLY };
  one = await startCopy();
  two = await startCopy();
});
afterEach(() => {
  for (const client of open.splice(0)) client.close();
  model.fallback = { text: REPLY };
});
afterAll(async () => {
  await one.close();
  await two.close();
  await model.close();
  await t.close();
});

const text = (words: string) => [{ kind: "paragraph", spans: [{ text: words }] }];
const PERSONA = "You are planning a rainy day out. Keep it short.";

interface Options {
  /** The AI always takes seat b. */
  aiSeat?: boolean;
  /** When the wait runs out, an AI takes the other seat. */
  fallback?: boolean;
  limitUsd?: number;
  hidden?: boolean;
  design?: boolean;
}

async function launched(options: Options = {}) {
  const checked = parseStudy({
    name: `agents-${randomUUID()}`,
    title: "A study with an AI",
    seats: [{ key: "a" }, options.aiSeat ? { key: "b", agent: "partner" } : { key: "b" }],
    channels: [{ key: "main" }],
    recruit: { from: "prolific" },
    models: { partner: { provider: "anthropic", model: "claude-sonnet-5-5", effort: "low" } },
    spending: { limitUsd: options.limitUsd ?? 5 },
    agents: { partner: { model: "partner", persona: PERSONA } },
    ...(options.hidden ? { tellings: { partnerIsAgent: "hidden" } } : {}),
    ...(options.design
      ? {
          design: {
            factors: [{ key: "secretcondition", levels: [{ key: "x" }, { key: "y" }] }],
          },
        }
      : {}),
    flow: [
      {
        key: "lobby",
        step: "lobby",
        waitSeconds: 10,
        ...(options.fallback ? { fallback: "agent", agent: "partner" } : {}),
      },
      { key: "chat", step: "activity", channel: "main", seconds: 60, start: "together" },
      {
        key: "after",
        step: "questions",
        title: "After",
        questions: [{ key: "how", kind: "text", text: "How was it?" }],
      },
      { key: "done", step: "end", blocks: text("Thank you.") },
    ],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  return { ...version, ...launch };
}

async function arrive(copy: { url: string }, code: string, id = `pid-${randomUUID()}`) {
  const entered = await enterByStudy(copy.url, code, undefined, { pid: id });
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  const client = await connectWithSession(copy.url, (entered.body as EnteredBody).session);
  open.push(client);
  return { client, id };
}

const agentsOf = (launchId: string) =>
  t.db
    .select()
    .from(participants)
    .where(and(eq(participants.launchId, launchId), isNotNull(participants.agent)));

async function waitedFor(launchId: string, seconds: number) {
  await t.db
    .update(participants)
    .set({ waitingSince: sql`clock_timestamp() - ${`${seconds} seconds`}::interval` })
    .where(and(eq(participants.launchId, launchId), isNotNull(participants.waitingSince)));
}

/** Presses Start on the "your partner is an AI" page, once it's there, and waits for the chat. */
async function start(client: TestClient) {
  await vi.waitFor(() => expect(client.flow.view.kind).toBe("told"), { timeout: 3000 });
  client.continueFrom("told");
  await vi.waitFor(() => expect(client.flow.view.kind).toBe("activity"), { timeout: 3000 });
}

test("a study with an AI seat matches one person with the AI at once", async () => {
  const l = await launched({ aiSeat: true });
  const { client } = await arrive(one, l.code);
  await vi.waitFor(() => expect(client.seat).toBe("a"));
  const [agent] = await agentsOf(l.launchId);
  expect(agent).toMatchObject({ agent: "partner", ending: null });
  expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(1);
  const ready = client.frames.map((frame) => JSON.parse(frame)).findLast((m) => m.type === "ready");
  expect(ready.others).toEqual([{ seat: "b", name: null, online: true, agent: true }]);
  await start(client);
  const joined = (await t.db.select().from(events).where(eq(events.type, "agent.joined"))).map(
    (event) => event.payload,
  );
  expect(joined).toContainEqual({ participantId: agent?.id, agent: "partner", reason: "seat" });
});

test("the AI replies through the same path as anyone, after a moment of typing", async () => {
  const l = await launched({ aiSeat: true, design: true });
  const { client } = await arrive(one, l.code);
  await start(client);
  await client.send("Where should we go first?");
  const [reply] = await client.waitForItems(1, 5000, "b");
  expect(reply?.delivery).toMatchObject({ fromSeat: "b", text: REPLY });
  // It was shown typing first.
  expect(client.others.some((m) => m.type === "typing" && m.seat === "b" && m.on === true)).toBe(
    true,
  );

  const [agent] = await agentsOf(l.launchId);
  const stored = await t.db
    .select({ id: deliveries.id })
    .from(deliveries)
    .innerJoin(seats, eq(seats.id, deliveries.toSeatId))
    .where(eq(seats.id, agent?.seatId ?? ""));
  expect(stored.length).toBeGreaterThanOrEqual(2);
  const [call] = await t.db.select().from(modelCalls).where(eq(modelCalls.studyId, l.studyId));
  expect(call).toMatchObject({ purpose: "agent", status: "ok", seatId: agent?.seatId });

  // What the model was given: the persona and the conversation, and nothing about conditions.
  const asked = JSON.stringify(model.requests.at(-1)?.body);
  expect(asked).toContain(PERSONA);
  expect(asked).toContain("Where should we go first?");
  expect(asked).not.toContain("secretcondition");
  expect(asked).not.toContain('"x"');
  const replied = (await t.db.select().from(events).where(eq(events.type, "agent.replied"))).map(
    (event) => event.payload,
  );
  expect(replied).toContainEqual({ participantId: agent?.id, callId: call?.id });
});

test("when the model fails, the AI says nothing that turn, and tries again on the next message", async () => {
  const l = await launched({ aiSeat: true });
  const { client } = await arrive(one, l.code);
  await start(client);
  model.fallback = { text: "", status: 500 };
  await client.send("Hello?");
  await new Promise((resolve) => setTimeout(resolve, 800));
  expect(client.items.filter((item) => item.delivery.fromSeat === "b")).toEqual([]);
  model.fallback = { text: REPLY };
  await client.send("Still there?");
  await client.waitForItems(1, 5000, "b");
});

test("someone nobody comes for gets an AI partner, is told so, and chats", async () => {
  const l = await launched({ fallback: true });
  const { client, id } = await arrive(one, l.code);
  await waitedFor(l.launchId, 11);
  await vi.waitFor(() => expect(client.seat).toBe("a"), { timeout: 3000 });
  expect(client.flow.view).toMatchObject({
    kind: "told",
    what: "partner-is-agent",
    why: "fallback",
  });
  const [person] = await t.db.select().from(participants).where(eq(participants.externalId, id));
  expect(person?.ending).toBeNull();
  await start(client);
  await client.send("Hi");
  await client.waitForItems(1, 5000, "b");
  const joined = (await t.db.select().from(events).where(eq(events.type, "agent.joined"))).map(
    (event) => (event.payload as { reason: string }).reason,
  );
  expect(joined).toContain("fallback");
});

test("at the spending limit, someone nobody comes for ends as before, with no AI", async () => {
  const l = await launched({ fallback: true, limitUsd: 0.01 });
  await t.db.insert(modelCalls).values({
    purpose: "agent",
    studyId: l.studyId,
    provider: "anthropic",
    modelAsked: "claude-sonnet-5-5",
    settings: {},
    input: {},
    status: "ok",
    ms: 1,
    costUsd: "0.02",
  });
  const { client } = await arrive(one, l.code);
  await waitedFor(l.launchId, 11);
  await vi.waitFor(() => expect(client.flow.view).toMatchObject({ ending: "no-partner" }), {
    timeout: 3000,
  });
  expect(await agentsOf(l.launchId)).toEqual([]);
});

test("a wait running out as a person arrives gives an AI partner or a person, never both", async () => {
  for (let round = 0; round < 20; round++) {
    const l = await launched({ fallback: true });
    const first = await arrive(round % 2 ? one : two, l.code);
    await waitedFor(l.launchId, 10);
    const second = await arrive(round % 2 ? two : one, l.code);
    await vi.waitFor(() => {
      if (!first.client.seat) throw new Error("nothing yet");
    });
    const made = await t.db.select().from(worlds).where(eq(worlds.launchId, l.launchId));
    const agents = await agentsOf(l.launchId);
    const humansIn = await t.db
      .select({ seatId: participants.seatId })
      .from(participants)
      .where(and(eq(participants.launchId, l.launchId), sql`${participants.agent} is null`));
    if (agents.length > 0) {
      // First with the AI; the second waits for someone else.
      expect(made).toHaveLength(1);
      expect(agents).toHaveLength(1);
      expect(humansIn.filter((human) => human.seatId !== null)).toHaveLength(1);
      expect(second.client.seat).toBeNull();
    } else {
      expect(made).toHaveLength(1);
      expect(humansIn.filter((human) => human.seatId !== null)).toHaveLength(2);
    }
    first.client.close();
    second.client.close();
  }
}, 60_000);

test("the AI is never counted away, and leaving ends it for the AI too", async () => {
  const l = await launched({ aiSeat: true });
  const { client, id } = await arrive(one, l.code);
  await start(client);
  // Long enough for the regular reconciling of who's away to have run.
  await t.db
    .update(participants)
    .set({ createdAt: sql`clock_timestamp() - interval '5 minutes'` })
    .where(eq(participants.launchId, l.launchId));
  await new Promise((resolve) => setTimeout(resolve, 800));
  const [agent] = await agentsOf(l.launchId);
  expect(agent?.awaySince).toBeNull();
  expect(client.flow.partner).toEqual({ state: "here" });
  client.sendRaw({ type: "leave" });
  await vi.waitFor(async () => {
    const [after] = await agentsOf(l.launchId);
    expect(after?.ending).toBe("partner-left");
  });
  const [person] = await t.db.select().from(participants).where(eq(participants.externalId, id));
  expect(person?.ending).toBe("left");
});

test("a study that hides it shows no page and no tag", async () => {
  const l = await launched({ aiSeat: true, hidden: true });
  const { client } = await arrive(one, l.code);
  await vi.waitFor(() => expect(client.flow.view.kind).toBe("activity"), { timeout: 3000 });
  const ready = client.frames.map((frame) => JSON.parse(frame)).findLast((m) => m.type === "ready");
  expect(ready.others).toEqual([{ seat: "b", name: null, online: true, agent: false }]);
});

test("the AI's seat goes on with the flow, and answers no questions", async () => {
  const l = await launched({ aiSeat: true });
  const { client } = await arrive(one, l.code);
  await start(client);
  const [agent] = await agentsOf(l.launchId);
  const [seat] = await t.db
    .select()
    .from(seats)
    .where(eq(seats.id, agent?.seatId ?? ""));
  expect(seat?.stageKey).toBe("chat");
  const asked = await t.db.execute<{ n: number }>(
    sql`select count(*)::int as n from answers where seat_id = ${agent?.seatId ?? null}`,
  );
  expect(asked[0]?.n).toBe(0);
});
