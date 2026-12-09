import { interfaceTexts, type Question } from "@eutropia/core";
import { expect, test } from "vitest";
import {
  amountText,
  countText,
  isSlide,
  money,
  parseAmount,
  sliderValue,
  splitReady,
  splitTotal,
  splitTotalText,
  stepped,
  withZeros,
} from "./answers";

type Split = Extract<Question, { kind: "split" }>;

const points: Split = {
  key: "own",
  kind: "split",
  text: "Divide 100 points.",
  optional: false,
  rows: [
    { key: "you", text: "You" },
    { key: "partner", text: "Your partner" },
    { key: "system", text: "The chat system" },
    { key: "maps", text: "The maps" },
  ],
  total: 100,
  step: 1,
  unit: "points",
};

const cents: Split = {
  key: "money",
  kind: "split",
  text: "Split the bonus.",
  optional: false,
  rows: [
    { key: "you", text: "You" },
    { key: "partner", text: "Your partner" },
  ],
  total: 50,
  step: 5,
  unit: "cents",
};

test("money is dollars and two digits of cents", () => {
  expect(money(50)).toBe("$0.50");
  expect(money(5)).toBe("$0.05");
  expect(money(0)).toBe("$0.00");
  expect(money(125)).toBe("$1.25");
  expect(money(-5)).toBe("-$0.05");
});

test("an amount is a plain number of points, or money for cents", () => {
  expect(amountText(points, 30)).toBe("30");
  expect(amountText(cents, 30)).toBe("$0.30");
});

test("a split's total adds its rows, and a row not given yet counts as nothing", () => {
  expect(splitTotal({})).toBe(0);
  expect(splitTotal({ you: 30, partner: 20, system: 30 })).toBe(80);
});

test("a split is ready when its rows add up exactly, zeros allowed, in its steps", () => {
  expect(splitReady(points, {})).toBe(false);
  expect(splitReady(points, { you: 30, partner: 20, system: 30 })).toBe(false);
  expect(splitReady(points, { you: 30, partner: 20, system: 30, maps: 20 })).toBe(true);
  // Rows left out are zeros.
  expect(splitReady(points, { you: 100 })).toBe(true);
  expect(splitReady(points, { you: 100, partner: 0, system: 0, maps: 0 })).toBe(true);
  expect(splitReady(points, { you: 101 })).toBe(false);
  expect(splitReady(points, { you: 105, partner: -5 })).toBe(false);
  expect(splitReady(points, { you: 50.5, partner: 49.5 })).toBe(false);
  // A row the question doesn't have.
  expect(splitReady(points, { you: 50, other: 50 })).toBe(false);
  expect(splitReady(cents, { you: 25, partner: 25 })).toBe(true);
  expect(splitReady(cents, { you: 27, partner: 23 })).toBe(false);
});

test("the running total says how far there is to go, or how far over", () => {
  expect(splitTotalText(points, { you: 30, partner: 20, system: 30 }, interfaceTexts)).toBe(
    "80 of 100 — 20 left",
  );
  expect(
    splitTotalText(points, { you: 30, partner: 20, system: 30, maps: 20 }, interfaceTexts),
  ).toBe("100 of 100");
  expect(splitTotalText(points, { you: 90, maps: 20 }, interfaceTexts)).toBe(
    "110 of 100 — 10 over",
  );
  expect(splitTotalText(points, {}, interfaceTexts)).toBe("0 of 100 — 100 left");
  expect(splitTotalText(cents, { you: 30, partner: 15 }, interfaceTexts)).toBe(
    "$0.45 of $0.50 — $0.05 left",
  );
  expect(splitTotalText(cents, { you: 25, partner: 25 }, interfaceTexts)).toBe("$0.50 of $0.50");
  expect(splitTotalText(cents, { you: 27, partner: 23 }, interfaceTexts)).toBe(
    "$0.50 of $0.50 — use steps of $0.05",
  );
});

test("a typed amount is whole points, or dollars turned into cents", () => {
  expect(parseAmount("30", "points")).toBe(30);
  expect(parseAmount(" 7 ", "points")).toBe(7);
  expect(parseAmount("", "points")).toBeNull();
  expect(parseAmount("-3", "points")).toBeNull();
  expect(parseAmount("2.5", "points")).toBeNull();
  expect(parseAmount("abc", "points")).toBeNull();
  expect(parseAmount("$0.30", "cents")).toBe(30);
  expect(parseAmount("0.3", "cents")).toBe(30);
  expect(parseAmount(".05", "cents")).toBe(5);
  expect(parseAmount("1", "cents")).toBe(100);
  expect(parseAmount("$", "cents")).toBeNull();
  expect(parseAmount("0.333", "cents")).toBeNull();
});

test("the steppers move in the question's steps, onto a step, and never below zero", () => {
  expect(stepped(undefined, 1, 5)).toBe(5);
  expect(stepped(undefined, -1, 5)).toBe(0);
  expect(stepped(20, 1, 5)).toBe(25);
  expect(stepped(20, -1, 5)).toBe(15);
  expect(stepped(0, -1, 5)).toBe(0);
  // Off a step, a press goes to the next step that way.
  expect(stepped(23, 1, 5)).toBe(25);
  expect(stepped(23, -1, 5)).toBe(20);
  expect(stepped(7, 1, 1)).toBe(8);
});

test("a place on the slider's track is a whole number in its range", () => {
  expect(sliderValue(0, 200, 0, 100)).toBe(0);
  expect(sliderValue(200, 200, 0, 100)).toBe(100);
  expect(sliderValue(70, 200, 0, 100)).toBe(35);
  expect(sliderValue(71, 200, 0, 100)).toBe(36);
  expect(sliderValue(-20, 200, 0, 100)).toBe(0);
  expect(sliderValue(260, 200, 0, 100)).toBe(100);
  expect(sliderValue(50, 0, 0, 100)).toBe(0);
  expect(sliderValue(100, 200, 1, 7)).toBe(4);
});

test("the note's count is how much is written of how much can be", () => {
  expect(
    countText(
      "sorry about the mill, I think we were looking at different things",
      280,
      interfaceTexts,
    ),
  ).toBe("65 of 280");
  expect(countText("", 280, interfaceTexts)).toBe("0 of 280");
});

test("a split is sent with every row, a row not given as a zero", () => {
  expect(withZeros(points, { you: 100 })).toEqual({ you: 100, partner: 0, system: 0, maps: 0 });
  expect(withZeros(cents, { partner: 25, you: 25 })).toEqual({ you: 25, partner: 25 });
});

test("a move on a slider's track is a slide only when it's more across than down", () => {
  // Too small to tell yet.
  expect(isSlide(2, 0)).toBe(false);
  expect(isSlide(12, 3)).toBe(true);
  expect(isSlide(-12, 3)).toBe(true);
  // A scroll of the page that started on the track.
  expect(isSlide(3, 30)).toBe(false);
  expect(isSlide(10, -10)).toBe(false);
});
