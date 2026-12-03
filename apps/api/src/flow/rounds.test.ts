import { readFile } from "node:fs/promises";
import path from "node:path";
import type { StudyDefinition } from "@eutropia/core";
import { expect, test } from "vitest";
import { roundAfter } from "./rounds.ts";

const fixture = path.resolve(
  import.meta.dirname,
  "../../../../packages/study-files/src/fixtures/map-task.json",
);

test("a stage written out from a rounds stage's `after` comes after its round, and no other does", async () => {
  const { flow } = JSON.parse(await readFile(fixture, "utf8")) as StudyDefinition;
  const after = (key: string) => roundAfter(flow, key)?.key ?? null;
  expect(after("change-1")).toBe("round-1");
  expect(after("score-2")).toBe("round-2");
  expect(after("judge-4")).toBe("round-4");
  // A round's `before` stages, even one whose key ends in the last round's number.
  expect(after("channel-2")).toBeNull();
  expect(after("check-2")).toBeNull();
  expect(after("privacy")).toBeNull();
  // Before any round, after the practice, and after the last round's own stages.
  expect(after("consent")).toBeNull();
  expect(after("end-survey")).toBeNull();
  expect(after("nowhere")).toBeNull();
});
