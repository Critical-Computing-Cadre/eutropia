import type { MadeUp } from "./messages.ts";

/** What happened to one made-up message. */
export interface Outcome {
  message: MadeUp;
  /** From sending the request to having the answer, or to giving up. */
  ms: number;
  /** The message's own delay under the study's rule, less the spell-check's margin. */
  budgetMs: number;
  /** `error` is a call that failed, was refused, or answered with something that isn't the schema. */
  status: "applied" | "unchanged" | "rejected" | "error";
  proposed?: string;
  /** The checks that failed, for a rejection. */
  failed?: { check: string; detail?: string }[];
  /** The kind of error, never its message, which can carry what was sent. */
  error?: string;
  costUsd: number;
}

const at = (sorted: number[], fraction: number) =>
  sorted[Math.floor((sorted.length - 1) * fraction)] ?? null;

/** The numbers the measurement reports, and up to ten rejections as examples. */
export function summarise(outcomes: Outcome[]) {
  const times = outcomes.map((outcome) => outcome.ms).sort((x, y) => x - y);
  const answered = outcomes.filter((outcome) => outcome.status !== "error");
  const count = (status: Outcome["status"]) =>
    outcomes.filter((outcome) => outcome.status === status).length;
  const rejectedBy: Record<string, number> = {};
  for (const outcome of outcomes) {
    for (const check of outcome.failed ?? []) {
      rejectedBy[check.check] = (rejectedBy[check.check] ?? 0) + 1;
    }
  }
  const byTypo: Record<string, Record<string, number>> = {};
  for (const outcome of outcomes) {
    const row = byTypo[outcome.message.typo] ?? {};
    row[outcome.status] = (row[outcome.status] ?? 0) + 1;
    byTypo[outcome.message.typo] = row;
  }
  const within = answered.filter((outcome) => outcome.ms <= outcome.budgetMs).length;
  return {
    messages: outcomes.length,
    p50Ms: at(times, 0.5),
    p95Ms: at(times, 0.95),
    maxMs: at(times, 1),
    // Of every message: an error never arrives in time.
    withinBudget: within,
    withinBudgetShare: outcomes.length === 0 ? null : within / outcomes.length,
    applied: count("applied"),
    unchanged: count("unchanged"),
    rejected: count("rejected"),
    errors: count("error"),
    errorKinds: [...new Set(outcomes.flatMap((outcome) => outcome.error ?? []))],
    rejectedBy,
    byTypo,
    costUsd: Number(outcomes.reduce((sum, outcome) => sum + outcome.costUsd, 0).toFixed(6)),
    exampleRejections: outcomes
      .filter((outcome) => outcome.status === "rejected")
      .slice(0, 10)
      .map((outcome) => ({
        typed: outcome.message.text,
        proposed: outcome.proposed,
        failed: outcome.failed,
      })),
  };
}
