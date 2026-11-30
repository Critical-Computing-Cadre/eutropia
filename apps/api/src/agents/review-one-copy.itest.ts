import { randomUUID } from "node:crypto";
import {
  activityRuns,
  importStudy,
  launchStudy,
  messages,
  participants,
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

// What the review of step 6 found about the job runner, on a single copy of the server.

let t: TestDb;
let model: StandIn;
let one: { url: string; close(): Promise<void> };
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
  // One copy only: with two, the other copy would pick up what this one was too busy for.
  one = await startCopy();
});
afterEach(() => {
  for (const client of open.splice(0)) client.close();
  model.fallback = answer;
});
afterAll(async () => {
  await one.close();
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

const _runsOf = (launchId: string) =>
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
const _aiMessages = (launchId: string) =>
  t.db
    .select({ text: messages.text })
    .from(messages)
    .innerJoin(participants, eq(participants.seatId, messages.fromSeatId))
    .where(and(eq(participants.launchId, launchId), isNotNull(participants.agent)));

test("one AI thinking slowly doesn't hold up another world's AI", async () => {
  const slow = await launched({ start: "together", persona: "SLOW persona." });
  const quick = await launched({ start: "together" });
  const s = await arrive(one, slow.code);
  const q = await arrive(one, quick.code);
  await start(s);
  await start(q);
  await s.send("Take your time");
  await new Promise((resolve) => setTimeout(resolve, 200));
  const sent = Date.now();
  await q.send("Quick one");
  await q.waitForItems(1, 5000, "s0");
  expect(Date.now() - sent).toBeLessThan(1500);
});
