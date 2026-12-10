import { createRandom, type Question, questionSchema } from "@eutropia/core";
import { describe, expect, test } from "vitest";
import { faults } from "../flow/advance.ts";
import { answerFor } from "./answers.ts";

const questions: Question[] = [
  questionSchema.parse({ key: "s", kind: "scale", text: "How much?", min: 1, max: 7 }),
  questionSchema.parse({
    key: "c",
    kind: "choice",
    text: "Which?",
    options: [
      { key: "x", text: "X" },
      { key: "y", text: "Y" },
      { key: "z", text: "Z" },
    ],
  }),
  questionSchema.parse({ key: "t", kind: "text", text: "Why?", maxLength: 12 }),
  questionSchema.parse({ key: "n", kind: "number", text: "Age?", min: 18, max: 99 }),
  questionSchema.parse({
    key: "m",
    kind: "split",
    text: "Share it.",
    rows: [
      { key: "you", text: "You" },
      { key: "partner", text: "Partner" },
    ],
    total: 50,
    step: 5,
    unit: "cents",
  }),
  questionSchema.parse({
    key: "b",
    kind: "split",
    text: "Blame.",
    rows: ["a", "b", "c", "d"].map((key) => ({ key, text: key })),
    total: 100,
  }),
];

describe("answerFor", () => {
  test("gives an answer the server accepts, for every kind, on many draws", () => {
    for (let seed = 0; seed < 200; seed++) {
      const random = createRandom(seed);
      for (const question of questions) {
        const value = answerFor(question, random);
        expect(
          faults([question], { [question.key]: value }),
          `${question.kind} ${JSON.stringify(value)}`,
        ).toEqual([]);
      }
    }
  });

  test("is the same for the same seed", () => {
    const one = questions.map((question) => answerFor(question, createRandom(7)));
    const two = questions.map((question) => answerFor(question, createRandom(7)));
    expect(one).toEqual(two);
  });

  test("spreads its choices", () => {
    const random = createRandom(3);
    const picked = new Set(
      Array.from({ length: 60 }, () => answerFor(questions[1] as Question, random)),
    );
    expect(picked).toEqual(new Set(["x", "y", "z"]));
  });
});
