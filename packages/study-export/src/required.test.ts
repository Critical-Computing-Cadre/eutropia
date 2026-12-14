import type { StudyDefinition } from "@eutropia/core";
import { expect, test } from "vitest";
import { toCsv } from "./csv.ts";
import { FILES } from "./files.ts";
import { MISSING, REQUIRED_FIELDS, requiredFor, unanswered, unfilled } from "./required.ts";

/** A file as CSV, from rows, as the export writes it. */
const csv = (rows: Record<string, string>[]) => toCsv(Object.keys(rows[0] ?? {}), rows);

test("every required field names a file and a column the export has", () => {
  for (const field of REQUIRED_FIELDS) {
    const file = FILES.find((candidate) => candidate.name === field.file);
    expect(file, `${field.item}: ${field.file}`).toBeDefined();
    expect(
      file?.columns.map(([name]) => name),
      `${field.item}: ${field.file} ${field.column}`,
    ).toContain(field.column);
  }
});

test("every field says where in the Report or a case study it comes from", () => {
  for (const field of [...REQUIRED_FIELDS, ...MISSING]) {
    expect(field.source, field.item).toMatch(
      /^(Report §3\.[3-7]|Blame case study|Verdict case study)/,
    );
  }
});

test("a file with no rows, a missing column, and an empty value are each named", () => {
  const files = new Map<string, string>([
    ["rounds.csv", csv([{ world_id: "w", stage: "round-1", end_reason: "" }])],
  ]);
  const problems = unfilled(files, REQUIRED_FIELDS);
  expect(problems).toContainEqual(
    expect.stringMatching(/^rounds\.csv end_reason is empty in 1 of 1 row/),
  );
  expect(problems).toContainEqual(expect.stringMatching(/^rounds\.csv reached: no such column/));
  expect(problems).toContainEqual(expect.stringMatching(/^strokes\.csv: no rows/));
});

test("a withdrawn person's emptied words don't count as missing", () => {
  const files = new Map<string, string>([
    [
      "people.csv",
      csv([
        { participant_id: "p1", world_id: "w", seat: "a", withdrawn_at: "2026-12-06T00:00:00Z" },
        { participant_id: "p2", world_id: "w", seat: "b", withdrawn_at: "" },
      ]),
    ],
    [
      "messages.csv",
      csv([
        { world_id: "w", from_seat: "a", text: "" },
        { world_id: "w", from_seat: "b", text: "" },
      ]),
    ],
  ]);
  const text = REQUIRED_FIELDS.filter(
    (field) => field.file === "messages.csv" && field.column === "text",
  );
  expect(unfilled(files, text)).toEqual(["messages.csv text is empty in 1 of 2 rows"]);
});

test("nothing the Report or the case study asks for is missing from the export", () => {
  // An item the export can't hold goes in MISSING, with why, and fails here until it can.
  expect(MISSING).toEqual([]);
});

test("a question someone reached and didn't answer is named; an optional one isn't", () => {
  const study = {
    flow: [
      {
        step: "questions",
        key: "before",
        questions: [
          { key: "age", kind: "number", optional: false },
          { key: "why", kind: "text", optional: true },
        ],
      },
      {
        step: "questions",
        key: "never",
        questions: [{ key: "x", kind: "number", optional: false }],
      },
    ],
  } as unknown as StudyDefinition;
  const files = new Map<string, string>([
    [
      "people.csv",
      csv([
        { participant_id: "p1", world_id: "", seat: "", is_ai: "false" },
        { participant_id: "p2", world_id: "", seat: "", is_ai: "false" },
      ]),
    ],
    [
      "events.csv",
      csv(
        ["p1", "p2"].map((id) => ({
          type: "stage.entered",
          world_id: "",
          seat: "",
          participant_id: id,
          payload: JSON.stringify({ stage: "before" }),
        })),
      ),
    ],
    ["answers.csv", csv([{ participant_id: "p1", stage: "before", question: "age" }])],
  ]);
  expect(unanswered(files, study)).toEqual([
    "answers.csv has no answer to before age from 1 person",
  ]);
});

test("a Messenger study's run must have its reactions, and may have forwards and article time", () => {
  // Only what the list reads: the template, a scripted seat, and its group's script.
  const messenger = {
    platform: { template: "messenger" },
    seats: [{ key: "me" }, { key: "m1", scripted: true }],
    channels: [],
    mediators: [],
    flow: [],
    scripts: {
      group: {
        lines: [
          { at: 1, seat: "m1", text: "hi" },
          { at: 2, seat: "m1", react: { to: 0, with: "👍" } },
        ],
      },
    },
  } as unknown as StudyDefinition;
  const asked = (study: StudyDefinition) =>
    requiredFor(study)
      .filter((field) => ["reactions.csv", "forwards.csv", "articles.csv"].includes(field.file))
      .map(
        (field) => `${field.file} ${field.column}${field.rowsOptional ? " (may have none)" : ""}`,
      );
  expect(asked(messenger)).toEqual([
    "reactions.csv seat",
    "reactions.csv emoji",
    "forwards.csv chats (may have none)",
    "articles.csv opened_at (may have none)",
    "articles.csv closed_at (may have none)",
    "articles.csv furthest (may have none)",
  ]);
  const plain = { ...messenger, platform: { template: "plain" } } as unknown as StudyDefinition;
  expect(asked(plain)).toEqual([]);
  // Taken back, a reaction's emoji is empty; never closed, an article has no end or depth.
  const files = new Map<string, string>([
    ["reactions.csv", csv([{ world_id: "w", seat: "m1", emoji: "" }])],
    ["articles.csv", csv([{ world_id: "w", opened_at: "t", closed_at: "", furthest: "" }])],
  ]);
  const fields = requiredFor(messenger).filter((field) =>
    ["reactions.csv", "articles.csv"].includes(field.file),
  );
  expect(unfilled(files, fields)).toEqual([]);
});

test("a Messenger run needs reactions only once someone finished, and so met them", () => {
  const messenger = {
    platform: { template: "messenger" },
    seats: [{ key: "me" }, { key: "m1", scripted: true }],
    channels: [],
    mediators: [],
    flow: [],
    scripts: {
      group: { lines: [{ at: 30, seat: "m1", react: { to: "answer", with: "👍" } }] },
    },
  } as unknown as StudyDefinition;
  const fields = requiredFor(messenger).filter((field) => field.file === "reactions.csv");
  const run = (ending: string) =>
    new Map<string, string>([
      ["people.csv", csv([{ participant_id: "p", ending }])],
      ["reactions.csv", ""],
    ]);
  // Everyone left before the first reaction: none is missing.
  expect(unfilled(run("left"), fields)).toEqual([]);
  expect(unfilled(run("finished"), fields)).toEqual(["reactions.csv: no rows"]);
});

test("a study that recruits asks for each person's id from where they came from", () => {
  const ids = (study: StudyDefinition) =>
    requiredFor(study).filter(
      (field) => field.file === "people.csv" && field.column === "recruit_id",
    );
  const base = {
    flow: [],
    scripts: {},
    seats: [],
    channels: [],
    mediators: [],
    platform: { template: "plain" },
  };
  const byLink = {
    ...base,
    recruit: { from: "link", links: { finished: "https://p.example/" } },
  } as unknown as StudyDefinition;
  expect(ids(byLink)).toHaveLength(1);
  expect(ids({ ...base } as unknown as StudyDefinition)).toEqual([]);
});

test("a label may be empty only in a study that can hide labels", () => {
  // Only what the check reads: the channels, the seats' features, and the design.
  const shown = {
    platform: { template: "plain", features: { messageLabels: true } },
    seats: [
      { key: "a", features: {} },
      { key: "b", features: {} },
    ],
    channels: [{ key: "main", label: "Sent from the chat", states: {} }],
    mediators: [],
    flow: [],
    scripts: {},
  } as unknown as StudyDefinition;
  const level = (features: Record<string, boolean>, seats = {}, rounds = {}) => ({
    design: {
      factors: [
        {
          key: "labels",
          levels: [
            { key: "on", features: {}, seats: {}, rounds: {} },
            { key: "off", features, seats, rounds },
          ],
        },
      ],
    },
  });
  const hidden = (study: object) => ({ ...shown, ...study }) as unknown as StudyDefinition;
  const files = new Map([["shown.csv", csv([{ world_id: "w", to_seat: "a", label: "" }])]]);
  const problems = (study: StudyDefinition) =>
    unfilled(
      files,
      requiredFor(study).filter((field) => field.file === "shown.csv" && field.column === "label"),
    );

  expect(problems(shown)).toEqual(["shown.csv label is empty in 1 of 1 row"]);
  // Off for a cell, for one seat in a cell, or for one round of a cell.
  expect(problems(hidden(level({ messageLabels: false })))).toEqual([]);
  expect(problems(hidden(level({}, { b: { features: { messageLabels: false } } })))).toEqual([]);
  expect(
    problems(hidden(level({}, {}, { "2": { features: { messageLabels: false }, seats: {} } }))),
  ).toEqual([]);
  // Off for the whole study, or a channel with no label.
  expect(
    problems(hidden({ platform: { template: "plain", features: { messageLabels: false } } })),
  ).toEqual([]);
  expect(
    problems(
      hidden({
        channels: [...shown.channels, { key: "side", label: null, states: {} }],
      }),
    ),
  ).toEqual([]);
});
