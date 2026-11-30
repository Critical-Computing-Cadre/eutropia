import { definitionSchema } from "@eutropia/core";
import { expect, test } from "vitest";
import {
  codesFor,
  completionUrl,
  entryUrl,
  isRecruitId,
  newCode,
  prolificSetting,
} from "./prolific.ts";

const base = {
  name: "day-out",
  title: "Plan a day out",
  seats: [{ key: "a" }, { key: "b" }],
  channels: [{ key: "main" }],
  flow: [
    { key: "consent", step: "page", blocks: [], decline: "I don't agree" },
    { key: "done", step: "end", blocks: [] },
  ],
};

test("a code is ten characters that can't be mistaken for each other, and no two are alike", () => {
  const codes = Array.from({ length: 1000 }, newCode);
  for (const code of codes) expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$/);
  expect(new Set(codes).size).toBe(1000);
});

test("a study gets a code for each of its endings, or one, or none", () => {
  const each = codesFor(definitionSchema.parse({ ...base, recruit: { from: "prolific" } }));
  expect(Object.keys(each)).toEqual([
    "finished",
    "declined",
    "no-partner",
    "partner-left",
    "left",
    "dropped",
  ]);
  expect(new Set(Object.values(each)).size).toBe(6);
  expect(each.finished).not.toBe(each.declined);
  const one = codesFor(
    definitionSchema.parse({ ...base, recruit: { from: "prolific", codes: "one" } }),
  );
  expect(Object.keys(one)).toEqual(["finished"]);
  expect(codesFor(definitionSchema.parse(base))).toEqual({});
});

test("the address that tells Prolific someone is done carries the code, escaped", () => {
  expect(completionUrl("https://app.prolific.com/submissions/complete", "A&B C")).toBe(
    "https://app.prolific.com/submissions/complete?cc=A%26B%20C",
  );
});

test("the link for Prolific asks it to fill in its three ids", () => {
  expect(entryUrl("https://chat.example.org/?study=abc123")).toBe(
    "https://chat.example.org/?study=abc123&PROLIFIC_PID={{%PROLIFIC_PID%}}&STUDY_ID={{%STUDY_ID%}}&SESSION_ID={{%SESSION_ID%}}",
  );
  expect(entryUrl("https://chat.example.org/")).toContain("/?PROLIFIC_PID=");
});

test("each ending has a line saying what to set for it in Prolific", () => {
  expect(prolificSetting("finished")).toBe("Completed");
  expect(prolificSetting("declined")).toBe("No consent, ask them to return");
  expect(prolificSetting("no-partner")).toBe("Completed, or a fixed payment for their time");
  expect(prolificSetting("partner-left")).toBe("Completed, or a fixed payment for their time");
  expect(prolificSetting("left")).toBe("Ask them to return");
  // Their own code, so a team can pay them less than finishing, or nothing.
  expect(prolificSetting("dropped")).toBe(
    "Your choice: a smaller fixed payment, or ask them to return",
  );
});

test("an id from a recruiter is 1 to 64 characters with no spaces", () => {
  expect(isRecruitId("5f3c2a1b9d8e7f6a5b4c3d2e")).toBe(true);
  expect(isRecruitId("test-1")).toBe(true);
  expect(isRecruitId("")).toBe(false);
  expect(isRecruitId("two words")).toBe(false);
  expect(isRecruitId("a\n")).toBe(false);
  // Nothing a database can't store, and nothing that can't be seen.
  expect(isRecruitId("a\u0000b")).toBe(false);
  expect(isRecruitId("a\u0007b")).toBe(false);
  expect(isRecruitId("caf\u00e9")).toBe(false);
  expect(isRecruitId("x".repeat(64))).toBe(true);
  expect(isRecruitId("x".repeat(65))).toBe(false);
});
