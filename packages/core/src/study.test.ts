import { expect, test } from "vitest";
import { definitionSchema } from "./study.ts";

const base = {
  name: "day-out",
  title: "Plan a day out",
  seats: [{ key: "a" }, { key: "b", name: "Alex", features: { timer: false } }],
  channels: [{ key: "main" }],
};

function problems(raw: unknown): string {
  const result = definitionSchema.safeParse(raw);
  if (result.success) throw new Error("expected problems");
  return result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n");
}

test("a study with no flow is one open chat on its first channel", () => {
  const study = definitionSchema.parse(base);
  expect(study.flow).toEqual([
    { key: "chat", step: "activity", channel: "main", seconds: null, start: "first" },
  ]);
  expect(study.platform).toEqual({ template: "plain", accent: "#1F5FBF", features: {} });
  expect(study.seats).toEqual([
    { key: "a", name: null, features: {} },
    { key: "b", name: "Alex", features: { timer: false } },
  ]);
  expect(study.channels).toEqual([{ key: "main", label: null }]);
  expect(study.delay).toEqual({ kind: "none" });
  expect(study.keepOrder).toBe(true);
});

test("stages get their defaults", () => {
  const study = definitionSchema.parse({
    ...base,
    flow: [
      { key: "welcome", step: "page", blocks: [] },
      {
        key: "before",
        step: "questions",
        title: "Before",
        questions: [{ key: "more", kind: "text", text: "Anything?" }],
      },
      { key: "chat", step: "activity", channel: "main", seconds: 300, start: "together" },
      {
        key: "survey",
        step: "link",
        blocks: [],
        url: "https://example.org/s?seat={seat}",
      },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  expect(study.flow[0]).toMatchObject({ button: "Continue" });
  expect(study.flow[1]).toMatchObject({ questions: [{ key: "more", optional: false }] });
  expect(study.flow[3]).toMatchObject({ button: "Continue" });
});

test("a scale needs a lowest point under its highest, and at most eleven points", () => {
  const scale = (min: number, max: number) => ({
    ...base,
    flow: [
      {
        key: "q",
        step: "questions",
        title: "Q",
        questions: [{ key: "s", kind: "scale", text: "How much?", min, max }],
      },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  expect(definitionSchema.safeParse(scale(1, 7)).success).toBe(true);
  expect(definitionSchema.safeParse(scale(0, 10)).success).toBe(true);
  expect(problems(scale(5, 5))).toContain("lowest");
  expect(problems(scale(0, 11))).toContain("eleven");
});

test("a choice needs two options with different keys", () => {
  const choice = (options: { key: string; text: string }[]) => ({
    ...base,
    flow: [
      {
        key: "q",
        step: "questions",
        title: "Q",
        questions: [{ key: "c", kind: "choice", text: "Which?", options }],
      },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  expect(problems(choice([{ key: "yes", text: "Yes" }]))).toContain("two");
  expect(
    problems(
      choice([
        { key: "yes", text: "Yes" },
        { key: "yes", text: "Yes again" },
      ]),
    ),
  ).toContain("used twice");
});

test("the flow's own mistakes are each named", () => {
  const text = problems({
    ...base,
    platform: { features: { reactions: true } },
    flow: [
      { key: "one", step: "page", blocks: [] },
      { key: "one", step: "activity", channel: "side" },
      { key: "survey", step: "link", blocks: [], url: "https://example.org/s" },
      { key: "done", step: "end", blocks: [] },
      { key: "after", step: "page", blocks: [] },
    ],
  });
  expect(text).toContain('the key "one" is used twice');
  expect(text).toContain('there\'s no channel called "side"');
  expect(text).toContain("{seat}");
  expect(text).toContain("an end stage has to be the last one");
  expect(text).toContain("the last stage has to be an end or an activity");
  expect(text).toContain("reactions");
});

test("an accent has to be a hex colour, and a link has to be a web address", () => {
  expect(problems({ ...base, platform: { accent: "blue" } })).toContain("accent");
  expect(
    problems({
      ...base,
      flow: [
        { key: "s", step: "link", blocks: [], url: "javascript:alert({seat})" },
        { key: "done", step: "end", blocks: [] },
      ],
    }),
  ).toContain("http");
});

test("a timed activity needs a stage after it", () => {
  const flow = [{ key: "chat", step: "activity", channel: "main", seconds: 60 }];
  expect(problems({ ...base, flow })).toContain("can't be the last stage");
  expect(
    definitionSchema.safeParse({
      ...base,
      flow: [...flow, { key: "done", step: "end", blocks: [] }],
    }).success,
  ).toBe(true);
});

test("a chat with no time limit can only be the last stage, since nothing else ends it", () => {
  const flow = [
    { key: "chat", step: "activity", channel: "main" },
    { key: "done", step: "end", blocks: [] },
  ];
  expect(problems({ ...base, flow })).toContain("needs a time limit");
});

test("one activity for now: a second would show the first one's messages", () => {
  const flow = [
    { key: "one", step: "activity", channel: "main", seconds: 60 },
    { key: "two", step: "activity", channel: "main", seconds: 60 },
    { key: "done", step: "end", blocks: [] },
  ];
  expect(problems({ ...base, flow })).toContain("only one activity");
});

test("a seat's fixed name is its key, and the old word is refused by name", () => {
  expect(problems({ ...base, seats: [{ role: "a" }, { key: "b" }] })).toContain(
    "seats.0.role: `role` is now `key`",
  );
});
