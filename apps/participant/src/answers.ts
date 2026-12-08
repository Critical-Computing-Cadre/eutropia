import { fill, type Question, type Texts } from "@eutropia/core";

type Split = Extract<Question, { kind: "split" }>;

/** A split's answer so far: a whole number for each row given. A row not given yet is a zero. */
export type SplitValues = Record<string, number>;

/** "$0.50" for 50 cents. */
export function money(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const whole = Math.abs(Math.round(cents));
  return `${sign}$${Math.floor(whole / 100)}.${String(whole % 100).padStart(2, "0")}`;
}

/** An amount of a split, as the person reads it: points as a number, cents as money. */
export function amountText(question: Pick<Split, "unit">, amount: number): string {
  return question.unit === "cents" ? money(amount) : String(amount);
}

/** What a split's rows add up to so far. */
export function splitTotal(values: SplitValues): number {
  return Object.values(values).reduce((sum, value) => sum + value, 0);
}

/** Every row given is one of the question's, and a whole, non-negative number of its steps. */
function inSteps(question: Split, values: SplitValues): boolean {
  return Object.entries(values).every(
    ([key, value]) =>
      question.rows.some((row) => row.key === key) &&
      Number.isInteger(value) &&
      value >= 0 &&
      value % question.step === 0,
  );
}

/**
 * Whether a split can be sent: its rows add up to exactly the total, in its steps. Zeros are
 * allowed, and a row not given counts as one; the app sends it as a zero.
 */
export function splitReady(question: Split, values: SplitValues): boolean {
  return inSteps(question, values) && splitTotal(values) === question.total;
}

/** The running total under a split: "80 of 100 — 20 left", "100 of 100", or "110 of 100 — 10 over". */
export function splitTotalText(question: Split, values: SplitValues, texts: Texts): string {
  const total = splitTotal(values);
  const sum = fill(texts.splitSum, {
    sum: amountText(question, total),
    total: amountText(question, question.total),
  });
  if (total < question.total) {
    return fill(texts.splitLeft, { sum, amount: amountText(question, question.total - total) });
  }
  if (total > question.total) {
    return fill(texts.splitOver, { sum, amount: amountText(question, total - question.total) });
  }
  if (!inSteps(question, values)) {
    return fill(texts.splitSteps, { sum, step: amountText(question, question.step) });
  }
  return sum;
}

/**
 * What a person typed into a split's row: whole points, or dollars and cents turned into cents.
 * Null if it's empty or isn't an amount.
 */
export function parseAmount(text: string, unit: Split["unit"]): number | null {
  const typed = text.trim();
  if (unit === "points") return /^\d+$/.test(typed) ? Number(typed) : null;
  const dollars = typed.replace(/^\$/, "");
  if (!/^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(dollars)) return null;
  return Math.round(Number(dollars) * 100);
}

/** A row's amount after a press of − (-1) or + (1): the next step that way, and never below 0. */
export function stepped(value: number | undefined, direction: 1 | -1, step: number): number {
  const now = value ?? 0;
  const next =
    direction === 1 ? Math.floor(now / step) * step + step : Math.ceil(now / step) * step - step;
  return Math.max(0, next);
}

/** The whole number at a place `x` along a slider's track `width` wide, from `min` to `max`. */
export function sliderValue(x: number, width: number, min: number, max: number): number {
  if (width <= 0) return min;
  const share = Math.min(1, Math.max(0, x / width));
  return Math.round(min + share * (max - min));
}

/** "66 of 280": how much of a note is written. */
export function countText(text: string, maxLength: number, texts: Texts): string {
  return fill(texts.countOf, { count: text.length, max: maxLength });
}

/** A split as it's sent: every row, in the question's order, a row not given as a zero. */
export function withZeros(question: Split, values: SplitValues): SplitValues {
  return Object.fromEntries(question.rows.map((row) => [row.key, values[row.key] ?? 0]));
}

/** How far a touch moves before a slider decides whether it's a slide or a scroll. */
const SLIDE_START = 4;

/**
 * Whether a move that began on a slider's track, `dx` across and `dy` down, is a slide. Only a
 * move more across than down is, so a scroll of the page that starts on a track stays a scroll.
 */
export function isSlide(dx: number, dy: number): boolean {
  return Math.abs(dx) > SLIDE_START && Math.abs(dx) > Math.abs(dy);
}
