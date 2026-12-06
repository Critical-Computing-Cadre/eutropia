import { pickFrom, type Question } from "@eutropia/core";
import type { Value } from "../flow/advance.ts";

/** What a simulated player writes in a text box, cut to the question's limit. */
const WRITTEN = "A simulated answer.";

/** A whole number from `min` to `max`, both included. */
function between(min: number, max: number, random: () => number): number {
  return min + Math.floor(random() * (max - min + 1));
}

/**
 * An answer a simulated player gives to a question: one the server accepts, drawn with `random`
 * so a run can be repeated. A split shares its total out among its rows a step at a time.
 */
export function answerFor(question: Question, random: () => number): Value {
  switch (question.kind) {
    case "scale":
    case "number":
      return between(question.min, question.max, random);
    case "choice":
      return pickFrom(question.options, random).key;
    case "text":
      return WRITTEN.slice(0, question.maxLength ?? WRITTEN.length);
    case "split": {
      const shares: Record<string, number> = Object.fromEntries(
        question.rows.map((row) => [row.key, 0]),
      );
      for (let left = question.total / question.step; left > 0; left--) {
        const row = pickFrom(question.rows, random).key;
        shares[row] = (shares[row] ?? 0) + question.step;
      }
      return shares;
    }
  }
}
