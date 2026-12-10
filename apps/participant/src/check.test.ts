import { type FlowView, interfaceTexts } from "@eutropia/core";
import { expect, test } from "vitest";
import { checkStatus, nextTry, wrongText } from "./check.ts";

const view: Extract<FlowView, { kind: "check" }> = {
  key: "check-1",
  step: 5,
  of: 30,
  kind: "check",
  text: "Right now, whose messages can the AI rewriter change?",
  options: [
    { key: "mine", text: "Only mine" },
    { key: "theirs", text: "Only my partner's" },
    { key: "both", text: "Both" },
    { key: "neither", text: "Neither" },
  ],
  tries: 2,
  triesLeft: 2,
  last: null,
  answer: null,
};

test("before any try, the check is asking", () => {
  expect(checkStatus(view)).toEqual({ kind: "asking" });
  expect(nextTry(view)).toBe(1);
});

test("after one wrong try, it says how many are left", () => {
  const wrong = { ...view, triesLeft: 1, last: { option: "neither", correct: false } };
  expect(checkStatus(wrong)).toEqual({ kind: "wrong", triesLeft: 1 });
  expect(nextTry(wrong)).toBe(2);
});

test("with no tries left, it shows the right option's text", () => {
  const out = { ...view, triesLeft: 0, last: { option: "mine", correct: false }, answer: "both" };
  expect(checkStatus(out)).toEqual({ kind: "answer", text: "Both" });
});

test("the wrong-try line counts the tries left", () => {
  expect(wrongText(1, interfaceTexts)).toBe("That's not right. You have 1 more try.");
  expect(wrongText(2, interfaceTexts)).toBe("That's not right. You have 2 more tries.");
});
