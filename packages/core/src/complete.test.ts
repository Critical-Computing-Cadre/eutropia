import { expect, test } from "vitest";
import { completeStages, isComplete } from "./complete.ts";
import { cells } from "./design.ts";
import { definitionSchema } from "./study.ts";

const base = {
  name: "x",
  title: "X",
  seats: [{ key: "a" }, { key: "b" }],
  channels: [{ key: "main" }],
  flow: [
    { key: "lobby", step: "lobby" },
    { key: "chat", step: "activity", channel: "main", seconds: 60, start: "together" },
    {
      key: "j1",
      step: "questions",
      title: "J",
      questions: [{ key: "q", kind: "text", text: "?" }],
    },
    {
      key: "j2",
      step: "questions",
      title: "J",
      questions: [{ key: "q", kind: "text", text: "?" }],
    },
    { key: "done", step: "end", blocks: [] },
  ],
};

const cellOf = (study: ReturnType<typeof definitionSchema.parse>, key: string) => {
  const found = cells(study).find((cell) => cell.key === key);
  if (!found) throw new Error(key);
  return found;
};

test("a study with no replace has no complete stages", () => {
  const study = definitionSchema.parse(base);
  expect(completeStages(study, cells(study)[0]!)).toBeNull();
});

test("a level's list wins over the study's, and a later factor's level wins", () => {
  const study = definitionSchema.parse({
    ...base,
    replace: { complete: ["j1"] },
    design: {
      factors: [
        { key: "f", levels: [{ key: "p", complete: ["j2"] }, { key: "q" }] },
        { key: "g", levels: [{ key: "r" }, { key: "s", complete: ["j1", "j2"] }] },
      ],
    },
  });
  expect(completeStages(study, cellOf(study, "p.r"))).toEqual(["j2"]);
  expect(completeStages(study, cellOf(study, "p.s"))).toEqual(["j1", "j2"]);
  expect(completeStages(study, cellOf(study, "q.r"))).toEqual(["j1"]);
});

test("a world is complete when every seat has answered every required stage", () => {
  const both = new Map([
    ["a", new Set(["judge-1", "judge-4"])],
    ["b", new Set(["judge-1", "judge-4", "extra"])],
  ]);
  expect(isComplete(both, ["judge-1", "judge-4"], ["a", "b"])).toBe(true);
  const missing = new Map([
    ["a", new Set(["judge-1", "judge-4"])],
    ["b", new Set(["judge-1"])],
  ]);
  expect(isComplete(missing, ["judge-1", "judge-4"], ["a", "b"])).toBe(false);
  // A seat with no record at all has answered nothing.
  expect(isComplete(new Map([["a", new Set(["judge-1"])]]), ["judge-1"], ["a", "b"])).toBe(false);
  // Nothing required: complete.
  expect(isComplete(new Map(), [], ["a", "b"])).toBe(true);
});
