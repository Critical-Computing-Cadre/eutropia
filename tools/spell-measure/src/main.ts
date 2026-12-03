/**
 * Measures the spell-check against the real model, with made-up messages: how long the model
 * takes, how often that fits inside each message's delay, how often the checks reject its
 * correction, and what it costs.
 *
 *   pnpm --filter @eutropia/spell-measure start -- --messages 300
 *
 * It costs money: it uses `ANTHROPIC_API_KEY` from `.env`, as the server does. It sends what the
 * server sends (the spell-check's prompt, schema and model settings from `map-task`), judges the
 * answer with the server's checks against the landmarks of the map the message was written for,
 * and gives each message the time the server would: its delay under `map-task`'s rule, less the
 * spell-check's margin. Unlike the server it waits for a slow answer (up to 20 seconds), so the
 * times show how far past the budget a late one goes.
 *
 * It stops early if more than a fifth of the first 50 calls fail. Nothing is written anywhere:
 * it prints one line of JSON with the totals and up to ten rejections, all from made-up text.
 */
import path from "node:path";
import { parseArgs } from "node:util";
import {
  judgeCorrection,
  SPELL_CHECK_MARGIN_MS,
  SPELL_SYSTEM,
  spellAnswerSchema,
} from "@eutropia/api/spell";
import { delayMs } from "@eutropia/core";
import { anthropicProvider, costUsd } from "@eutropia/models";
import { loadStudy } from "@eutropia/study-files";
import { landmarkNames } from "@eutropia/tasks";
import { madeUpMessages } from "./messages.ts";
import { type Outcome, summarise } from "./summary.ts";

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: {
    messages: { type: "string", default: "300" },
    seed: { type: "string", default: "1" },
  },
});
// Never more than the 300 this measurement was agreed for.
const count = Math.min(Number(values.messages), 300);

// The key is read as the server reads it, and never printed.
const apiKey = process.env.ANTHROPIC_API_KEY;
if (!apiKey) throw new Error("ANTHROPIC_API_KEY isn't set. It belongs in .env.");
const provider = anthropicProvider({ apiKey });

const loaded = await loadStudy(
  path.resolve(import.meta.dirname, "../../../studies/examples/map-task"),
);
if (!loaded.ok) throw new Error(loaded.problems.join(" "));
const study = loaded.study;
const mediator = study.mediators.find((candidate) => candidate.kind === "spell-check");
if (mediator?.kind !== "spell-check") throw new Error("map-task has no spell-check.");
const spec = study.models[mediator.model];
if (!spec) throw new Error(`map-task has no model ${mediator.model}.`);
const task = study.tasks.map;
if (task?.kind !== "map") throw new Error("map-task has no map task.");

// For each map, the names on each role's own map to write with, and both maps' to protect, as
// the server protects them.
const sets = Object.fromEntries(
  Object.entries(task.sets).map(([key, set]) => [
    key,
    {
      giver: set.giver.landmarks.map((landmark) => landmark.name),
      follower: set.follower.landmarks.map((landmark) => landmark.name),
    },
  ]),
);
const messages = madeUpMessages(count, sets, Number(values.seed));

const outcomes: Outcome[] = [];
for (const message of messages) {
  const set = task.sets[message.set];
  if (!set) throw new Error(`No map ${message.set}.`);
  const budgetMs = delayMs(study.delay, message.text) - SPELL_CHECK_MARGIN_MS;
  const started = performance.now();
  try {
    const reply = await provider.complete({
      spec,
      system: SPELL_SYSTEM,
      messages: [{ role: "user", text: message.text }],
      schema: spellAnswerSchema,
      signal: AbortSignal.timeout(20_000),
    });
    const ms = Math.round(performance.now() - started);
    const cost = costUsd(reply.model, reply.usage) ?? 0;
    const parsed = spellAnswerSchema.safeParse(reply.parsed);
    if (reply.stop === "refusal" || !parsed.success) {
      const error = reply.stop === "refusal" ? "refused" : "malformed";
      outcomes.push({ message, ms, budgetMs, status: "error", error, costUsd: cost });
    } else {
      const judged = judgeCorrection(
        message.text,
        parsed.data.text,
        mediator.checks,
        landmarkNames(set),
      );
      outcomes.push({
        message,
        ms,
        budgetMs,
        status: judged.status,
        proposed: parsed.data.text,
        ...(judged.status === "rejected"
          ? {
              failed: judged.checks
                .filter((check) => !check.passed)
                .map(({ check, detail }) => ({ check, ...(detail ? { detail } : {}) })),
            }
          : {}),
        costUsd: cost,
      });
    }
  } catch (error) {
    // The kind of error only: its message can carry what was sent.
    outcomes.push({
      message,
      ms: Math.round(performance.now() - started),
      budgetMs,
      status: "error",
      error: error instanceof Error ? error.constructor.name : "error",
      costUsd: 0,
    });
  }
  const errors = outcomes.filter((outcome) => outcome.status === "error").length;
  if (outcomes.length <= 50 && errors > 10) {
    console.log(
      JSON.stringify({
        stopped: "over a fifth of the first 50 calls failed",
        ...summarise(outcomes),
      }),
    );
    process.exit(1);
  }
  if (outcomes.length % 25 === 0) process.stderr.write(`${outcomes.length} of ${count}\n`);
}

console.log(
  JSON.stringify({
    model: spec.model,
    effort: spec.effort ?? null,
    thinking: spec.thinking ?? null,
    delay: study.delay,
    marginMs: SPELL_CHECK_MARGIN_MS,
    ...summarise(outcomes),
  }),
);
