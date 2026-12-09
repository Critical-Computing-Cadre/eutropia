import type { StudyDefinition } from "@eutropia/core";
import { expect, test } from "vitest";
import { toCsv } from "./csv.ts";
import { FILES } from "./files.ts";
import { MISSING, REQUIRED_FIELDS, unanswered, unfilled } from "./required.ts";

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
