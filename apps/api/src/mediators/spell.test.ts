import type { SpellCheck } from "@eutropia/core";
import { expect, test } from "vitest";
import { judgeCorrection, partnerText, SPELL_SYSTEM, spellAnswerSchema } from "./spell.ts";

const checks: SpellCheck[] = [
  "same-words-same-order",
  { "max-edits": 2 },
  { protect: "landmarks", distance: 2 },
];
const landmarks = ["Old Mill", "Fox Den", "Stone Bridge"];

test("a typo fixed within the checks is applied", () => {
  const judged = judgeCorrection("Go passt the bridge", "Go past the bridge", checks, landmarks);
  expect(judged.status).toBe("applied");
  expect(judged.checks.every((check) => check.passed)).toBe(true);
});

test("the same words, spaced differently, are unchanged", () => {
  expect(judgeCorrection("Go  left now", "Go left now", checks, landmarks).status).toBe(
    "unchanged",
  );
});

test("a correction near a landmark is rejected, and says which check", () => {
  const judged = judgeCorrection("Go to the Mil", "Go to the Mill", checks, landmarks);
  expect(judged.status).toBe("rejected");
  expect(judged.checks.filter((check) => !check.passed).map((check) => check.check)).toEqual([
    "protect",
  ]);
});

test("the model is asked for the whole message, as JSON", () => {
  expect(SPELL_SYSTEM).toContain("Return the whole message");
  expect(spellAnswerSchema.parse({ text: "hi" })).toEqual({ text: "hi" });
});

test("the partner's text keeps the typed spacing, with each word replaced by its correction", () => {
  expect(partnerText("turn  lfet\nhree ", "turn left here")).toBe("turn  left\nhere ");
  expect(partnerText("\tgo  pas teh mill", "go past the mill")).toBe("\tgo  past the mill");
});
