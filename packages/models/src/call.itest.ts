import { createHash } from "node:crypto";
import { events, importStudy, modelCalls } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";
import { anthropicProvider } from "./anthropic.ts";
import { callModel } from "./call.ts";
import { type StandIn, standInServer } from "./testing.ts";

let t: TestDb;
let server: StandIn;
const said: string[] = [];

beforeAll(async () => {
  for (const method of ["log", "error", "warn", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
      said.push(parts.map(String).join(" "));
    });
  }
  t = await withTestDb();
  server = await standInServer();
});
afterAll(async () => {
  await server.close();
  await t.close();
});

async function study() {
  const checked = parseStudy({
    name: `models-${crypto.randomUUID()}`,
    title: "A study that calls a model",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  return importStudy(t.db, checked.study, await testTeam(t.db));
}

const replies = z.object({ replies: z.array(z.string()) });
const spec = {
  provider: "anthropic",
  model: "claude-haiku-5-5",
  effort: "low",
  maxTokens: 500,
} as const;
const words = "My secret plan is the aquarium.";

function ask(studyId: string, more: Partial<Parameters<typeof callModel>[2]> = {}) {
  return callModel(
    t.db,
    { anthropic: anthropicProvider({ apiKey: "k", baseUrl: server.url }) },
    {
      purpose: "suggest",
      studyId,
      limitUsd: 1,
      spec,
      system: "Suggest replies.",
      messages: [{ role: "user", text: words }],
      schema: replies,
      budgetMs: 500,
      ...more,
    },
  );
}

const record = async (callId: string) => {
  const [row] = await t.db.select().from(modelCalls).where(eq(modelCalls.id, callId));
  if (!row) throw new Error("expected a record");
  return row;
};

test("a call that works is recorded whole: settings, words, answer, time, tokens and cost", async () => {
  const s = await study();
  server.next({ text: JSON.stringify({ replies: ["Yes"] }), input: 1000, output: 200 });
  const result = await ask(s.studyId);
  expect(result).toMatchObject({ status: "ok", parsed: { replies: ["Yes"] } });
  const row = await record(result.callId);
  expect(row).toMatchObject({
    purpose: "suggest",
    studyId: s.studyId,
    provider: "anthropic",
    modelAsked: "claude-haiku-5-5",
    modelAnswered: "claude-haiku-5-5",
    settings: { effort: "low", maxTokens: 500 },
    status: "ok",
    inputTokens: 1000,
    outputTokens: 200,
  });
  expect(Number(row.costUsd)).toBeCloseTo(0.0002, 7);
  expect(JSON.stringify(row.input)).toContain(words);
  expect(row.ms).toBeGreaterThanOrEqual(0);
  const [logged] = await t.db.select().from(events).where(eq(events.type, "model.called"));
  expect(logged?.payload).toEqual({
    callId: result.callId,
    purpose: "suggest",
    status: "ok",
    ms: row.ms,
  });
});

test("a slow model is cut off at the budget and recorded as late", async () => {
  const s = await study();
  server.next({ text: "{}", delayMs: 2000 });
  const started = Date.now();
  const result = await ask(s.studyId, { budgetMs: 200 });
  expect(Date.now() - started).toBeLessThan(1000);
  expect(result.status).toBe("late");
  expect(await record(result.callId)).toMatchObject({
    status: "late",
    output: null,
    costUsd: null,
  });
});

test("a failure, a refusal and malformed output are each recorded with their reason", async () => {
  const s = await study();
  server.next({ text: "", status: 500 });
  expect((await ask(s.studyId)).status).toBe("failed");
  server.next({ text: "", stop: "refusal" });
  const refused = await ask(s.studyId);
  expect(refused.status).toBe("refused");
  server.next({ text: "nonsense" });
  const malformed = await ask(s.studyId);
  expect(malformed.status).toBe("failed");
  expect(await record(malformed.callId)).toMatchObject({ reason: "malformed" });
});

test("a study at its limit makes no call", async () => {
  const s = await study();
  server.next({ text: JSON.stringify({ replies: [] }), input: 10_000_000, output: 0 });
  await ask(s.studyId);
  const before = server.requests.length;
  const result = await ask(s.studyId);
  expect(result.status).toBe("over-budget");
  expect(server.requests.length).toBe(before);
  expect(await record(result.callId)).toMatchObject({ status: "over-budget", ms: 0 });
});

test("no one's words reach the event log or the console", async () => {
  const logged = JSON.stringify(await t.db.select().from(events));
  expect(logged).not.toContain("aquarium");
  expect(said.join("\n")).not.toContain("aquarium");
});

test("a call records which key and which address it went to, but never the key", async () => {
  const { studyId } = await study();
  const key = "sk-a-key-that-must-never-be-stored-4f1e";
  const result = await callModel(
    t.db,
    { anthropic: anthropicProvider({ apiKey: key, baseUrl: server.url }) },
    {
      purpose: "suggest",
      studyId,
      limitUsd: 1,
      spec,
      system: "Suggest replies.",
      messages: [{ role: "user", text: words }],
      schema: replies,
      budgetMs: 10_000,
    },
  );
  const [row] = await t.db.select().from(modelCalls).where(eq(modelCalls.id, result.callId));
  // The first 12 hex digits of the key's SHA-256: enough to tell keys apart, not to use one.
  const expected = `sha256:${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
  expect(row?.keyId).toBe(expected);
  expect(row?.endpoint).toBe(server.url);
  const stored = JSON.stringify(await t.db.select().from(modelCalls));
  expect(stored).not.toContain(key);
  // Anthropic's own address, when none is given.
  expect(anthropicProvider({ apiKey: key }).whose?.(spec).endpoint).toBe(
    "https://api.anthropic.com",
  );
});
