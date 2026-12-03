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

/** A word without what isn't a letter or a digit at either end: `"(Mil)!"` is `"Mil"`. */
function stripPunctuation(word: string): string {
  return word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

/**
 * Whether a changed word is near a landmark. Both its typed and corrected forms are compared,
 * ignoring case, with each whole name and each word inside one: "Mil" to "Mill" is caught by
 * "Mill" in "Old Mill". Each form is compared as it is and with the punctuation at its ends taken
 * off, and either one near enough fails the check: otherwise "mil..." to "mill..." would be three
 * edits from "Mill", and get through.
 */
function protect(
  changed: [string, string][],
  protectedNames: string[],
  distance: number,
): CheckResult {
  const targets = [...new Set(protectedNames.flatMap((name) => [name, ...wordsOf(name)]))];
  const near: string[] = [];
  for (const [typed, proposed] of changed) {
    const forms = [typed, proposed].flatMap((word) => [word, stripPunctuation(word)]);
    // A word that was only punctuation has nothing left to compare once it's stripped.
    for (const word of new Set(forms.filter((form) => form.length > 0))) {
      for (const target of targets) {
        const edits = editDistance(word.toLowerCase(), target.toLowerCase());
        if (edits <= distance) near.push(`"${word}" is ${edits} from "${target}"`);
      }
    }
  }
  if (near.length === 0) return { check: "protect", passed: true };
  return { check: "protect", passed: false, detail: near.join("; ") };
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
    } else if (typeof check === "object" && "max-edits" in check) {
      results.push(maxEdits(changed, check["max-edits"]));
    } else {
      results.push(protect(changed, names, check.distance));
    }
  }
  return results;
}
