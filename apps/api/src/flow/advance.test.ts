import type { Question } from "@eutropia/core";
import { describe, expect, test } from "vitest";
import { faults, type Values } from "./advance.ts";

const split: Question = {
  key: "share",
  kind: "split",
  text: "How should the points be shared?",
  optional: false,
  rows: [
    { key: "me", text: "Me" },
    { key: "you", text: "My partner" },
    { key: "pot", text: "The pot" },
  ],
  total: 100,
  step: 5,
  unit: "points",
};

const number: Question = {
  key: "guess",
  kind: "number",
  text: "How many?",
  optional: false,
  min: 0,
  max: 100,
};

const note: Question = {
  key: "note",
  kind: "text",
  text: "A note",
  optional: true,
  maxLength: 10,
};

describe("a split", () => {
  test.each([
    ["every row a multiple of the step, summing to the total", { me: 50, you: 45, pot: 5 }],
    ["a row of nothing", { me: 100, you: 0, pot: 0 }],
  ])("is right with %s", (_name, share) => {
    expect(faults([split], { share })).toEqual([]);
  });

  test.each([
    ["a sum one under", { me: 50, you: 45, pot: 4 }],
    ["a sum one over", { me: 50, you: 45, pot: 6 }],
    ["a row off the step", { me: 51, you: 44, pot: 5 }],
    ["a fraction", { me: 50.5, you: 44.5, pot: 5 }],
    ["a negative", { me: 110, you: -5, pot: -5 }],
    ["a missing row", { me: 100, you: 0 }],
    ["an extra row", { me: 100, you: 0, pot: 0, more: 0 }],
    ["words", "all of it"],
    ["a number", 100],
    ["a list", [50, 50, 0]],
    ["a row that isn't a number", { me: "50", you: 50, pot: 0 }],
  ])("is wrong with %s", (_name, share) => {
    expect(faults([split], { share } as unknown as Values)).toEqual(["share"]);
  });

  test("a step of 1 takes any whole numbers that sum to the total", () => {
    expect(faults([{ ...split, step: 1 }], { share: { me: 33, you: 33, pot: 34 } })).toEqual([]);
  });

  test("left out is wrong unless the split is optional", () => {
    expect(faults([split], {})).toEqual(["share"]);
    expect(faults([{ ...split, optional: true }], {})).toEqual([]);
  });
});

describe("a number", () => {
  test.each([0, 37, 100])("%s is in range", (guess) => {
    expect(faults([number], { guess })).toEqual([]);
  });
  test.each([-1, 101, 2.5, "37", Number.NaN])("%s is wrong", (guess) => {
    expect(faults([number], { guess } as Values)).toEqual(["guess"]);
  });
});

describe("a text with a most length", () => {
  test("takes up to its length", () => {
    expect(faults([note], { note: "x".repeat(10) })).toEqual([]);
  });
  test("refuses more than its length", () => {
    expect(faults([note], { note: "x".repeat(11) })).toEqual(["note"]);
  });
  test("without one, takes up to 10,000 characters", () => {
    const plain: Question = { key: "note", kind: "text", text: "A note", optional: true };
    expect(faults([plain], { note: "x".repeat(10_000) })).toEqual([]);
    expect(faults([plain], { note: "x".repeat(10_001) })).toEqual(["note"]);
  });
});
