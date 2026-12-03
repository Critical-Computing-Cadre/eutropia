import { expect, test } from "vitest";
import { madeUpMessages } from "./messages.ts";
import { type Outcome, summarise } from "./summary.ts";

const sets = {
  one: { giver: ["Old Mill", "Fox Den"], follower: ["Old Mill", "Badger Sett"] },
  two: { giver: ["Windmill", "Well"], follower: ["Windmill", "Fountain"] },
};

test("the made-up messages are the same for the same seed, half from each role", () => {
  const messages = madeUpMessages(300, sets, 7);
  expect(madeUpMessages(300, sets, 7)).toEqual(messages);
  expect(madeUpMessages(300, sets, 8)).not.toEqual(messages);
  expect(messages).toHaveLength(300);
  expect(messages.filter((message) => message.role === "giver")).toHaveLength(150);
});

test("most have a typo, some in a landmark's name, and some have none", () => {
  const messages = madeUpMessages(300, sets, 7);
  const kinds = (typo: string) => messages.filter((message) => message.typo === typo).length;
  expect(kinds("none")).toBeGreaterThan(30);
  expect(kinds("landmark")).toBeGreaterThan(20);
  expect(kinds("word")).toBeGreaterThan(120);
  // A message with no typo uses its set's landmark names as they are.
  for (const message of messages.filter((made) => made.typo === "none")) {
    expect(message.text).not.toMatch(/\{[A-Z]\}/);
  }
});

const outcome = (ms: number, status: Outcome["status"], more: Partial<Outcome> = {}): Outcome => ({
  message: { role: "giver", set: "one", text: `typed ${ms}`, typo: "word" },
  ms,
  budgetMs: 3000,
  status,
  costUsd: 0.0001,
  ...more,
});

test("the summary counts outcomes, the share in time, and rejections by check", () => {
  const outcomes = [
    outcome(500, "applied"),
    outcome(900, "unchanged"),
    outcome(3500, "applied"),
    outcome(1000, "rejected", {
      proposed: "fixed",
      failed: [{ check: "protect", detail: '"Mil" is 1 from "Mill"' }],
    }),
    outcome(20_000, "error", { error: "APIConnectionTimeoutError", costUsd: 0 }),
  ];
  const summary = summarise(outcomes);
  expect(summary).toMatchObject({
    messages: 5,
    p50Ms: 1000,
    maxMs: 20_000,
    applied: 2,
    unchanged: 1,
    rejected: 1,
    errors: 1,
    // The late answer and the error don't count as in time.
    withinBudget: 3,
    withinBudgetShare: 0.6,
    rejectedBy: { protect: 1 },
    errorKinds: ["APIConnectionTimeoutError"],
    costUsd: 0.0004,
  });
  expect(summary.exampleRejections).toEqual([
    {
      typed: "typed 1000",
      proposed: "fixed",
      failed: [{ check: "protect", detail: '"Mil" is 1 from "Mill"' }],
    },
  ]);
});

test("no more than ten rejections are kept as examples", () => {
  const outcomes = Array.from({ length: 15 }, (_, i) => outcome(i, "rejected"));
  expect(summarise(outcomes).exampleRejections).toHaveLength(10);
});
