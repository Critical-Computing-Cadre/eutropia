import { expect, test } from "vitest";
import { deliverySteps } from "./steps.ts";

const rule = { kind: "fixed", ms: 300 } as const;

test("a delivery that arrives when the rule says has one step", () => {
  const at = new Date("2026-01-01T00:00:00.300Z");
  expect(deliverySteps(rule, 300, at, at)).toEqual([{ kind: "delay", rule, ms: 300 }]);
});

test("a delivery that waited behind an earlier message says how long", () => {
  const ruleAt = new Date("2026-01-01T00:00:00.300Z");
  const deliverAt = new Date("2026-01-01T00:00:01.000Z");
  expect(deliverySteps(rule, 300, ruleAt, deliverAt)).toEqual([
    { kind: "delay", rule, ms: 300 },
    { kind: "keep-order", waitedMs: 700 },
  ]);
});
