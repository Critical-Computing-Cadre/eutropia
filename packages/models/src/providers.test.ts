import { PRICED_ANTHROPIC_MODELS } from "@eutropia/core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { anthropicProvider } from "./anthropic.ts";
import { openAiProvider } from "./openai.ts";
import { costUsd } from "./prices.ts";
import { type StandIn, standInServer } from "./testing.ts";
import { MalformedOutput } from "./types.ts";

let server: StandIn;
beforeAll(async () => {
  server = await standInServer();
});
afterAll(async () => {
  await server.close();
});

const replies = z.object({ replies: z.array(z.string()) });
const never = () => new AbortController().signal;

test("Anthropic, through its own SDK: the model, effort, system and format are sent as the spec says", async () => {
  server.next({
    text: JSON.stringify({ replies: ["Yes", "No", "Maybe"] }),
    input: 120,
    output: 30,
  });
  const provider = anthropicProvider({ apiKey: "test-key", baseUrl: server.url });
  const result = await provider.complete({
    spec: { provider: "anthropic", model: "claude-haiku-5-5", effort: "low", maxTokens: 1000 },
    system: "Suggest replies.",
    messages: [{ role: "user", text: "Lunch?" }],
    schema: replies,
    signal: never(),
  });
  expect(result).toMatchObject({
    parsed: { replies: ["Yes", "No", "Maybe"] },
    model: "claude-haiku-5-5",
    stop: "end_turn",
    usage: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0 },
  });
  const sent = server.requests.at(-1);
  expect(sent?.path).toBe("/v1/messages");
  // SDK 1.x sends the key as a bearer token.
  expect(sent?.headers.authorization).toBe("Bearer test-key");
  expect(sent?.body).toMatchObject({
    model: "claude-haiku-5-5",
    max_tokens: 1000,
    system: "Suggest replies.",
    messages: [{ role: "user", content: "Lunch?" }],
    output_config: { effort: "low", format: { type: "json_schema" } },
  });
  // Thinking is the model's own default unless the spec turns it off.
  expect(sent?.body).not.toHaveProperty("thinking");
  // Haiku has no automatic fallback, and nothing asks for one.
  expect(sent?.body).not.toHaveProperty("fallbacks");
});

test("a spec can turn thinking off, for speed", async () => {
  server.next({ text: JSON.stringify({ replies: [] }) });
  const provider = anthropicProvider({ apiKey: "k", baseUrl: server.url });
  await provider.complete({
    spec: {
      provider: "anthropic",
      model: "claude-haiku-5-5",
      effort: "low",
      maxTokens: 300,
      thinking: false,
    },
    system: "s",
    messages: [{ role: "user", text: "x" }],
    schema: replies,
    signal: never(),
  });
  expect(server.requests.at(-1)?.body).toMatchObject({ thinking: { type: "disabled" } });
});

test("Anthropic models that can fall back ask for it, and the model that answered is reported", async () => {
  server.next({ text: "Sure, the museum.", answeredBy: "claude-sonnet-5" });
  const provider = anthropicProvider({ apiKey: "test-key", baseUrl: server.url });
  const result = await provider.complete({
    spec: { provider: "anthropic", model: "claude-sonnet-5-5", effort: "low", maxTokens: 1000 },
    system: "Be a partner.",
    messages: [{ role: "user", text: "Where first?" }],
    signal: never(),
  });
  expect(result).toMatchObject({ text: "Sure, the museum.", model: "claude-sonnet-5" });
  const sent = server.requests.at(-1);
  expect(sent?.body).toMatchObject({ fallbacks: "default" });
  expect(sent?.headers["anthropic-beta"]).toContain("server-side-fallback-2026-07-01");
});

test("a refusal comes back as a refusal, and an abort stops the request", async () => {
  const provider = anthropicProvider({ apiKey: "test-key", baseUrl: server.url });
  const spec = { provider: "anthropic", model: "claude-haiku-5-5", maxTokens: 500 } as const;
  server.next({ text: "", stop: "refusal" });
  const refused = await provider.complete({
    spec,
    system: "s",
    messages: [{ role: "user", text: "x" }],
    signal: never(),
  });
  expect(refused.stop).toBe("refusal");

  server.next({ text: "late", delayMs: 2000 });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  const started = Date.now();
  await expect(
    provider.complete({
      spec,
      system: "s",
      messages: [{ role: "user", text: "x" }],
      signal: controller.signal,
    }),
  ).rejects.toThrow();
  expect(Date.now() - started).toBeLessThan(1000);
});

test("an OpenAI-style server is asked for the same thing in its own shape", async () => {
  server.next({ text: JSON.stringify({ replies: ["A", "B"] }), input: 50, output: 10 });
  const provider = openAiProvider({ apiKey: "local-key", baseUrl: `${server.url}/v1` });
  const result = await provider.complete({
    spec: { provider: "openai", model: "local-model", maxTokens: 300 },
    system: "Suggest replies.",
    messages: [{ role: "user", text: "Lunch?" }],
    schema: replies,
    signal: never(),
  });
  expect(result).toMatchObject({
    parsed: { replies: ["A", "B"] },
    model: "local-model",
    usage: { inputTokens: 50, outputTokens: 10 },
  });
  const sent = server.requests.at(-1);
  expect(sent?.path).toBe("/v1/chat/completions");
  expect(sent?.headers.authorization).toBe("Bearer local-key");
  expect(sent?.body).toMatchObject({
    model: "local-model",
    max_tokens: 300,
    messages: [
      { role: "system", content: "Suggest replies." },
      { role: "user", content: "Lunch?" },
    ],
    response_format: { type: "json_schema" },
  });
});

test("Anthropic output that doesn't fit the schema is a MalformedOutput, not anything else", async () => {
  server.next({ text: "not json at all" });
  const provider = anthropicProvider({ apiKey: "k", baseUrl: server.url });
  await expect(
    provider.complete({
      spec: { provider: "anthropic", model: "claude-haiku-5-5", maxTokens: 100 },
      system: "s",
      messages: [{ role: "user", text: "x" }],
      schema: replies,
      signal: never(),
    }),
  ).rejects.toBeInstanceOf(MalformedOutput);
});

test("output that doesn't fit the schema is no parse, not a crash", async () => {
  server.next({ text: "not json at all" });
  const provider = openAiProvider({ apiKey: "k", baseUrl: `${server.url}/v1` });
  const result = await provider.complete({
    spec: { provider: "openai", model: "m", maxTokens: 100 },
    system: "s",
    messages: [{ role: "user", text: "x" }],
    schema: replies,
    signal: never(),
  });
  expect(result.parsed).toBeUndefined();
});

test("cost comes from the tokens and the dated price table", () => {
  const usage = {
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
  expect(costUsd("claude-haiku-5-5", usage)).toBeCloseTo(0.6, 6);
  expect(costUsd("claude-sonnet-5-5", usage)).toBeCloseTo(12, 6);
  expect(
    costUsd("claude-sonnet-5-5", {
      ...usage,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 1_000_000,
    }),
  ).toBeCloseTo(0.1, 6);
  // A model with no price is counted as unknown, not as free.
  expect(costUsd("local-model", usage)).toBeNull();
});

test("every Anthropic model a study may name has a price", () => {
  const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
  for (const model of PRICED_ANTHROPIC_MODELS) expect(costUsd(model, usage)).not.toBeNull();
});
