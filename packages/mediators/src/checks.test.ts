import type { SpellCheck } from "@eutropia/core";
import { describe, expect, test } from "vitest";
import { checkCorrection, editDistance, wordsOf } from "./checks.ts";

const all: SpellCheck[] = [
  "same-words-same-order",
  { "max-edits": 2 },
  { protect: "landmarks", distance: 2 },
];
const names = ["Old Mill", "Fox Den"];

describe("editDistance", () => {
  test("counts the letters added, taken away or changed, case included", () => {
    expect(editDistance("teh", "the")).toBe(2);
    expect(editDistance("Mill", "Mil")).toBe(1);
    expect(editDistance("mill", "Mill")).toBe(1);
    expect(editDistance("", "den")).toBe(3);
    expect(editDistance("same", "same")).toBe(0);
    expect(editDistance("👍", "o")).toBe(1);
  });
});

describe("wordsOf", () => {
  test("splits on whitespace, keeping punctuation with its word", () => {
    expect(wordsOf("  go left,  then\tright. ")).toEqual(["go", "left,", "then", "right."]);
    expect(wordsOf("   ")).toEqual([]);
  });
});

describe("checkCorrection", () => {
  test("a correction near a landmark's word is refused, and says which", () => {
    const results = checkCorrection("go pass teh mill", "go past the mill", all, names);
    expect(results.map(({ check, passed }) => ({ check, passed }))).toEqual([
      { check: "same-words-same-order", passed: true },
      { check: "max-edits", passed: true },
      { check: "protect", passed: false },
    ]);
    const detail = results[2]?.detail ?? "";
    expect(detail).toContain('"teh"');
    expect(detail).toContain('"Den"');
    expect(detail).toContain("2");
  });

  test("added words fail the first check, and the rest are skipped", () => {
    expect(checkCorrection("go left", "go to the left", all, names)).toEqual([
      { check: "same-words-same-order", passed: false, detail: expect.any(String) },
      { check: "max-edits", passed: false, detail: "skipped" },
      { check: "protect", passed: false, detail: "skipped" },
    ]);
  });

  test("both the typed and the corrected word are checked against names and their words", () => {
    const results = checkCorrection("head to fox dne", "head to fox den", all, names);
    expect(results[2]?.passed).toBe(false);
    expect(results[2]?.detail).toContain('"dne"');
    expect(results[2]?.detail).toContain('"den"');
    expect(results[2]?.detail).toContain('"Den"');
  });

  test("a word changed by more than the limit fails max-edits", () => {
    // Case counts: "lfet" to "Left" is three edits.
    const [edits] = checkCorrection("go lfet", "go Left", [{ "max-edits": 2 }], []);
    expect(edits).toMatchObject({ check: "max-edits", passed: false });
    expect(edits?.detail).toContain('"lfet"');
    expect(checkCorrection("go lfet", "go left", [{ "max-edits": 2 }], [])).toEqual([
      { check: "max-edits", passed: true },
    ]);
  });

  test("an unchanged message passes everything, and words are compared one to one", () => {
    expect(checkCorrection("by the mill", "by the mill", all, names)).toEqual([
      { check: "same-words-same-order", passed: true },
      { check: "max-edits", passed: true },
      { check: "protect", passed: true },
    ]);
    // The word check counts the words, and lines them up one to one. A swap is then two
    // changed words, each judged by max-edits.
    expect(checkCorrection("left go", "go left", all, [])).toEqual([
      { check: "same-words-same-order", passed: true },
      { check: "max-edits", passed: false, detail: expect.any(String) },
      { check: "protect", passed: true },
    ]);
  });

  test("without the word check, words that don't line up fail the others", () => {
    expect(
      checkCorrection(
        "go left",
        "go to the left",
        [{ "max-edits": 2 }, { protect: "landmarks", distance: 2 }],
        [],
      ),
    ).toEqual([
      { check: "max-edits", passed: false, detail: expect.any(String) },
      { check: "protect", passed: false, detail: expect.any(String) },
    ]);
  });
});
