import type { DelayRule } from "./delay.ts";

/** How a spell-check came out, once settled. */
export const SPELL_CHECK_STATUSES = [
  "applied",
  "unchanged",
  "rejected",
  "late",
  "failed",
  "over-budget",
] as const;
export type SpellCheckStatus = (typeof SPELL_CHECK_STATUSES)[number];

/**
 * One thing that happened to a message between being sent and being shown to one seat.
 * Mediators add their own kinds later. A delivery keeps its steps, in order.
 */
export type DeliveryStep =
  | { kind: "delay"; rule: DelayRule; ms: number }
  | { kind: "keep-order"; waitedMs: number }
  /** A spell-check settled. Only `applied` changed the text; any other status left it as typed. */
  | { kind: "spell-check"; status: SpellCheckStatus; mediator: string };

/** The steps for a delivery held by a delay rule, and maybe held longer to keep order. */
export function deliverySteps(
  rule: DelayRule,
  ms: number,
  ruleAt: Date,
  deliverAt: Date,
): DeliveryStep[] {
  const steps: DeliveryStep[] = [{ kind: "delay", rule, ms }];
  const waitedMs = deliverAt.getTime() - ruleAt.getTime();
  if (waitedMs > 0) {
    steps.push({ kind: "keep-order", waitedMs });
  }
  return steps;
}
