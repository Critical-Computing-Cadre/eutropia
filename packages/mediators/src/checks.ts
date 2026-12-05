import type { SpellCheck } from "@eutropia/core";

export type { SpellCheck };

/**
 * The checks a spell-check's proposed correction has to pass before anyone sees it. The model
 * proposes; these decide. Each is plain code, so what a correction can and can't do is fixed by
 * the study file, not by the model.
 */

/** One check's verdict on a correction. `detail` says why it failed, or that it was skipped. */
export type CheckResult = { check: string; passed: boolean; detail?: string };

/** Levenshtein distance: how many letters added, taken away or changed. Case counts. */
export function editDistance(first: string, second: string): number {
  // By character, not by UTF-16 unit, so an emoji is one letter.
  const a = [...first];
  const b = [...second];
  // One row of the table at a time: `row[j]` is the distance from the first i letters of a to
  // the first j letters of b.
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const change = a[i - 1] === b[j - 1] ? 0 : 1;
      next[j] = Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + change);
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

/** A message's words: what's between whitespace. Punctuation stays part of its word. */
export function wordsOf(text: string): string[] {
  return text.split(/\s+/).filter((word) => word.length > 0);
}

const nameOf = (check: SpellCheck): string =>
  typeof check === "string" ? check : "max-edits" in check ? "max-edits" : "protect";

/** The words that differ, typed and corrected, at the same place. */
function changedWords(typed: string[], corrected: string[]): [string, string][] {
  return typed.flatMap((word, at): [string, string][] => {
    const proposed = corrected[at] ?? "";
    return word === proposed ? [] : [[word, proposed]];
  });
}

function maxEdits(changed: [string, string][], limit: number): CheckResult {
  const over = changed
    .map(([typed, proposed]) => ({ typed, proposed, edits: editDistance(typed, proposed) }))
    .filter(({ edits }) => edits > limit);
  if (over.length === 0) return { check: "max-edits", passed: true };
  const said = over.map(
    ({ typed, proposed, edits }) => `"${typed}" to "${proposed}" is ${edits} edits`,
  );
  return { check: "max-edits", passed: false, detail: `${said.join("; ")}, over ${limit}` };
}

/** What's left of a word once its letters are taken out: its punctuation, digits and marks. */
const notLetters = (word: string): string => word.replace(/\p{L}/gu, "");

/** A word's capitals, in order. */
const capitals = (word: string): string => word.replace(/[^\p{Lu}\p{Lt}]/gu, "");

/** Whether a word's first letter is a capital. */
const startsCapital = (word: string): boolean => /^[^\p{L}]*[\p{Lu}\p{Lt}]/u.test(word);

/**
 * A changed word may change only its small letters. Anything that isn't a letter (punctuation,
 * an apostrophe, a digit, a hyphen) stays as it was, in the same order, and so do its capitals:
 * none added, removed, or turned small, and the first letter keeps its case. So "rigth" to "right"
 * and "Teh" to "The" pass, and "dont" to "don't", "here" to "Here" and "left." to "left" don't.
 */
function lettersOnly(changed: [string, string][]): CheckResult {
  const problems = changed.flatMap(([typed, proposed]) => {
    const found: string[] = [];
    if (notLetters(typed) !== notLetters(proposed)) {
      found.push(`"${typed}" to "${proposed}" changes its punctuation`);
    }
    if (
      capitals(typed) !== capitals(proposed) ||
      startsCapital(typed) !== startsCapital(proposed)
    ) {
      found.push(`"${typed}" to "${proposed}" changes a capital`);
    }
    return found;
  });
  if (problems.length === 0) return { check: "letters-only", passed: true };
  return { check: "letters-only", passed: false, detail: problems.join("; ") };
}

/** A word without what isn't a letter or a digit at either end: `"(Mil)!"` is `"Mil"`. */
function stripPunctuation(word: string): string {
  return word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

/** How many letters a word of a several-word landmark needs before it is protected on its own. */
const SHORTEST_PROTECTED_WORD = 4;

/**
 * Whether a changed word is near a landmark. Names and words are compared ignoring case, and each
 * word's typed and corrected forms are compared as they are and with the punctuation at their
 * ends taken off, and either one near enough fails the check: otherwise "mil..." to "mill..."
 * would be three edits from "Mill", and get through. A changed word at position `at` fails when,
 * for some landmark name:
 *
 * 1. the name is one word, and the word is near it, however short it is ("Well", "Pond");
 * 2. the name has several words, and either
 *    (a) the word is near one of the name's words of four or more letters ("Mill" in "Old Mill").
 *        Shorter words ("Old", "Fox", "Den") aren't protected alone: they sit within two edits of
 *        too many ordinary words ("Wat" and "Oak", "from" and "Fox"), which refused 14% of good
 *        corrections; or
 *    (b) a run of as many consecutive words as the name has, that includes this one, is near the
 *        whole name, in the typed words or in the corrected ones: "fix den" to "fox den" is one
 *        edit from "Fox Den". This is what protects the short words of a name when they're
 *        together.
 */
function protect(
  typedWords: string[],
  correctedWords: string[],
  changedAt: number[],
  protectedNames: string[],
  distance: number,
): CheckResult {
  const names = [...new Set(protectedNames)].map((name) => ({ name, words: wordsOf(name) }));
  const near = new Set<string>();
  const compare = (found: string, target: string) => {
    const edits = editDistance(found.toLowerCase(), target.toLowerCase());
    if (edits <= distance) near.add(`"${found}" is ${edits} from "${target}"`);
  };
  for (const at of changedAt) {
    // A word that was only punctuation has nothing left to compare once it's stripped.
    const forms = [typedWords[at] ?? "", correctedWords[at] ?? ""].flatMap((word) => [
      word,
      stripPunctuation(word),
    ]);
    for (const word of new Set(forms.filter((form) => form.length > 0))) {
      for (const { name, words } of names) {
        if (words.length === 1) {
          compare(word, name);
          continue;
        }
        for (const part of new Set(words.map(stripPunctuation))) {
          if ([...part].length >= SHORTEST_PROTECTED_WORD) compare(word, part);
        }
      }
    }
    for (const { name, words } of names) {
      const size = words.length;
      if (size < 2) continue;
      for (const list of [typedWords, correctedWords]) {
        // A token that is only punctuation isn't a word: the runs are over the words left, and
        // `place` is where this changed word sits among them.
        const kept = list.map(stripPunctuation).filter((word) => word.length > 0);
        const place = list.slice(0, at).filter((word) => stripPunctuation(word).length > 0).length;
        if (stripPunctuation(list[at] ?? "").length === 0) continue;
        // Every run of `size` words that includes this one.
        for (let start = Math.max(0, place - size + 1); start <= place; start++) {
          if (start + size > kept.length) break;
          compare(kept.slice(start, start + size).join(" "), name);
        }
      }
    }
  }
  if (near.size === 0) return { check: "protect", passed: true };
  return { check: "protect", passed: false, detail: [...near].join("; ") };
}

/**
 * Runs a spell-check's checks on a proposed correction, one result for each, in order. When the
 * words don't line up one to one, nothing after the word check can compare them: if the word
 * check is there they're skipped, and otherwise they fail.
 */
export function checkCorrection(
  typed: string,
  corrected: string,
  checks: SpellCheck[],
  protectedNames: string[],
): CheckResult[] {
  // Composed, so an accented letter is one letter however it was encoded: "é" typed as "e" and a
  // combining accent is one edit from "e", not two.
  const typedWords = wordsOf(typed.normalize("NFC"));
  const correctedWords = wordsOf(corrected.normalize("NFC"));
  const names = protectedNames.map((name) => name.normalize("NFC"));
  const lineUp = typedWords.length === correctedWords.length;
  const changed = lineUp ? changedWords(typedWords, correctedWords) : [];
  const counts = `${typedWords.length} words typed, ${correctedWords.length} proposed`;

  const results: CheckResult[] = [];
  let skipping = false;
  for (const check of checks) {
    const name = nameOf(check);
    if (skipping) {
      results.push({ check: name, passed: false, detail: "skipped" });
    } else if (check === "same-words-same-order") {
      if (lineUp) {
        results.push({ check: name, passed: true });
      } else {
        results.push({ check: name, passed: false, detail: counts });
        skipping = true;
      }
    } else if (!lineUp) {
      results.push({ check: name, passed: false, detail: `the words don't line up: ${counts}` });
    } else if (check === "letters-only") {
      results.push(lettersOnly(changed));
    } else if (typeof check === "object" && "max-edits" in check) {
      results.push(maxEdits(changed, check["max-edits"]));
    } else {
      const changedAt = typedWords.flatMap((word, at) => (word === correctedWords[at] ? [] : [at]));
      results.push(protect(typedWords, correctedWords, changedAt, names, check.distance));
    }
  }
  return results;
}
