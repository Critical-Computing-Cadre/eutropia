import { expect, test } from "vitest";
import { z } from "zod";
import { anthropicProvider } from "./anthropic.ts";
import { costUsd } from "./prices.ts";
import type { ModelSpec } from "./types.ts";

// Four real calls, two to each model the example studies use, costing about two cents in all.
// Each prints what it took and what it cost.

const apiKey = process.env.ANTHROPIC_API_KEY ?? "";
const provider = anthropicProvider({ apiKey });
const conversation = [
  { role: "user" as const, text: "It's raining. Where should we go first today?" },
  { role: "assistant" as const, text: "Somewhere indoors. The aquarium opens at ten." },
  { role: "user" as const, text: "Good idea. Then lunch somewhere nearby?" },
];

test.skipIf(!apiKey)("Claude Haiku 5.5 suggests three short replies", async () => {
  const spec: ModelSpec = {
    provider: "anthropic",
    model: "claude-haiku-5-5",
    effort: "low",
    maxTokens: 1000,
  };
  // Once as the model's default, and once with thinking off, which is what suggestions use.
  for (const thinking of [undefined, false]) {
    const started = performance.now();
    const reply = await provider.complete({
      spec: { ...spec, thinking },
      system:
        "You suggest replies in a chat between two people planning a day out. Give three short replies the person could send next, in their voice, each under twelve words.",
      messages: conversation,
      schema: z.object({ replies: z.array(z.string()).length(3) }),
      signal: AbortSignal.timeout(10_000),
    });
    const ms = Math.round(performance.now() - started);
    const cost = costUsd(reply.model, reply.usage);
    process.stderr.write(
      `haiku, thinking ${thinking === false ? "off" : "on"}: ${ms} ms, $${cost?.toFixed(6)}, ${JSON.stringify(reply.usage)}\n`,
    );
    expect((reply.parsed as { replies: string[] }).replies).toHaveLength(3);
    expect(cost).toBeLessThan(0.01);
  }
});

test.skipIf(!apiKey)("Claude Sonnet 5.5 answers as a partner, in a short message", async () => {
  const spec: ModelSpec = {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    effort: "low",
    maxTokens: 1000,
  };
  for (let round = 0; round < 2; round++) {
    const started = performance.now();
    const reply = await provider.complete({
      spec,
      system:
        "You are planning a rainy day out with a partner in a short text chat. Write one short, plain message, as a person would.",
      messages: [{ role: "user", text: "Hi! Where should we start?" }],
      signal: AbortSignal.timeout(30_000),
    });
    const ms = Math.round(performance.now() - started);
    const cost = costUsd(reply.model, reply.usage);
    process.stderr.write(
      `sonnet: ${ms} ms, answered by ${reply.model}, $${cost?.toFixed(6)}, ${JSON.stringify(reply.usage)}\n`,
    );
    expect(reply.text.length).toBeGreaterThan(0);
    expect(cost).toBeLessThan(0.05);
  }
});
