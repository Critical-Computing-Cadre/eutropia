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
    const results = checkCorrection("go to the mil", "go to the mill", all, names);
    expect(results.map(({ check, passed }) => ({ check, passed }))).toEqual([
      { check: "same-words-same-order", passed: true },
      { check: "max-edits", passed: true },
      { check: "protect", passed: false },
    ]);
    const detail = results[2]?.detail ?? "";
    expect(detail).toContain('"mil"');
    expect(detail).toContain('"Mill"');
    expect(detail).toContain("1");
  });

  test("added words fail the first check, and the rest are skipped", () => {
    expect(checkCorrection("go left", "go to the left", all, names)).toEqual([
      { check: "same-words-same-order", passed: false, detail: expect.any(String) },
      { check: "max-edits", passed: false, detail: "skipped" },
      { check: "protect", passed: false, detail: "skipped" },
    ]);
  });

  test("both the typed and the corrected word are checked against a name's long words", () => {
    const results = checkCorrection("head to the mil", "head to the mill", all, names);
    expect(results[2]?.passed).toBe(false);
    expect(results[2]?.detail).toContain('"mil" is 1 from "Mill"');
    expect(results[2]?.detail).toContain('"mill" is 0 from "Mill"');
  });

  test("a run of words as long as the name is compared with the whole name", () => {
    const results = checkCorrection("head to fox dne", "head to fox den", all, names);
    expect(results[2]?.passed).toBe(false);
    expect(results[2]?.detail).toContain('"fox dne" is 2 from "Fox Den"');
    expect(results[2]?.detail).toContain('"fox den" is 0 from "Fox Den"');
  });

  describe("protect: whole names, and words of four or more letters", () => {
    const protectOnly: SpellCheck[] = [{ protect: "landmarks", distance: 2 }];
    const passes = (typed: string, corrected: string, landmarks: string[]) =>
      checkCorrection(typed, corrected, protectOnly, landmarks)[0]?.passed;

    test("short words of a longer name aren't protected on their own", () => {
      expect(passes("edeg", "edge", ["Fox Den"])).toBe(true);
      expect(passes("Wat", "What", ["Oak Tree"])).toBe(true);
      expect(passes("form", "from", ["Fox Den"])).toBe(true);
    });

    test("a word of four or more letters is protected", () => {
      expect(passes("go to the mil", "go to the mill", ["Old Mill"])).toBe(false);
      expect(passes("past the stone brige", "past the stone bridge", ["Stone Bridge"])).toBe(false);
    });

    test("a one-word name is protected however short it is", () => {
      expect(passes("wel", "well", ["Well"])).toBe(false);
    });

    test("a run of words near the whole name is protected", () => {
      const result = checkCorrection("the fix den", "the fox den", protectOnly, ["Fox Den"])[0];
      expect(result).toMatchObject({ passed: false });
      expect(result?.detail).toContain('"fix den" is 1 from "Fox Den"');
      expect(passes("the ok tree", "the oak tree", ["Oak Tree"])).toBe(false);
      expect(passes("old mil", "old mill", ["Old Mill"])).toBe(false);
    });

    test("runs at the start and end of a message, and names longer than the message", () => {
      expect(passes("fix den", "fox den", ["Fox Den"])).toBe(false);
      expect(passes("go to fox dne", "go to fox den", ["Fox Den"])).toBe(false);
      expect(passes("mil", "mill", ["Old Mill"])).toBe(false);
    });

    test("a run with punctuation inside or a lone dash is still compared", () => {
      expect(passes("fox, dne", "fox, den", ["Fox Den"])).toBe(false);
      // A dash isn't a word: the run skips it, and has no double space.
      const result = checkCorrection("- fix den", "- fox den", protectOnly, ["Fox Den"])[0];
      expect(result).toMatchObject({ passed: false });
      expect(result?.detail).toContain('"fix den" is 1 from "Fox Den"');
      expect(passes("fix - den", "fox - den", ["Fox Den"])).toBe(false);
    });

    test("a three-word name is compared as a run of three", () => {
      expect(passes("Old Stone Brige", "Old Stone Bridge", ["Old Stone Bridge"])).toBe(false);
      expect(passes("the ld thing", "the old thing", ["Old Stone Bridge"])).toBe(true);
    });

    test("punctuation doesn't hide a protected word", () => {
      expect(passes("mil...", "mill...", ["Old Mill"])).toBe(false);
    });
  });

  test("punctuation next to a word doesn't hide it from the landmark check", () => {
    // Each repairs a typo in "Mill". Compared raw, "mil..." is three edits from "mill".
    for (const [typed, corrected] of [
      ["go to the mil...", "go to the mill..."],
      ["past the (mil)!", "past the (mill)!"],
      ['"Mil",', '"Mill",'],
    ] as const) {
      const results = checkCorrection(typed, corrected, all, names);
      expect(
        results.find((r) => r.check === "protect"),
        typed,
      ).toMatchObject({ passed: false });
      expect(results.find((r) => r.check === "protect")?.detail, typed).toContain('"Mill"');
    }
  });

  test("an accented letter is one letter, however it's encoded", () => {
    // "Château" typed with a combining circumflex, and the landmark with a composed one. As code
    // points, "Cha\u0302teu" is three from "château"; as letters it's one.
    const results = checkCorrection(
      "the Cha\u0302teu",
      "the Cha\u0302teau",
      [{ protect: "landmarks", distance: 1 }],
      ["Ch\u00e2teau"],
    );
    expect(results).toEqual([{ check: "protect", passed: false, detail: expect.any(String) }]);
    // max-edits counts letters too: "café" to "cafés" is one edit, with the accent typed apart.
    expect(checkCorrection("cafe\u0301", "cafés", [{ "max-edits": 1 }], [])).toEqual([
      { check: "max-edits", passed: true },
    ]);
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

describe("letters-only", () => {
  const lettersOnly: SpellCheck[] = ["same-words-same-order", "letters-only"];
  const verdict = (typed: string, corrected: string) =>
    checkCorrection(typed, corrected, lettersOnly, [])[1];

  test("a spelling fix that changes only small letters passes", () => {
    expect(verdict("turn rigth untill the well", "turn right until the well")).toEqual({
      check: "letters-only",
      passed: true,
    });
    // A capital that stays where it was is fine.
    expect(verdict("Teh path goes left", "The path goes left")?.passed).toBe(true);
  });

  test("adding, removing or moving a capital is refused, and says which word", () => {
    for (const [typed, corrected] of [
      ["here it is", "Here it is"],
      ["Here it is", "here it is"],
      ["go to teh lake", "go to the Lake"],
      ["helo there", "heLlo there"],
    ] as const) {
      const result = verdict(typed, corrected);
      expect(result?.passed).toBe(false);
      expect(result?.detail).toContain("capital");
    }
    expect(verdict("here it is", "Here it is")?.detail).toContain('"here" to "Here"');
  });

  test("adding, removing or changing punctuation is refused, and says which word", () => {
    for (const [typed, corrected] of [
      ["dont go left", "don't go left"],
      ["go left.", "go left"],
      ["go left", "go left!"],
      ["really?", "really!"],
      ["e-mail me", "email me"],
    ] as const) {
      const result = verdict(typed, corrected);
      expect(result?.passed).toBe(false);
      expect(result?.detail).toContain("punctuation");
    }
    expect(verdict("dont go left", "don't go left")?.detail).toContain('"dont" to "don\'t"');
  });

  test("a word with punctuation can still have its letters fixed", () => {
    expect(verdict("go rigth, then stop.", "go right, then stop.")?.passed).toBe(true);
  });

  test("digits count as more than letters: 2nd to second is refused", () => {
    expect(verdict("the 2nd turn", "the second turn")?.passed).toBe(false);
  });

  test("when the words don't line up it's skipped, like the other checks", () => {
    expect(verdict("go left", "go to the left")).toEqual({
      check: "letters-only",
      passed: false,
      detail: "skipped",
    });
  });
});
