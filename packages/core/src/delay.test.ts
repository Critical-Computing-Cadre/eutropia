import { describe, expect, test } from "vitest";
import { arrivalTime, delayMs } from "./delay.ts";

/** The blame study's rule: 3 seconds, plus 30 ms a character, up to 6 seconds. */
const blame = { kind: "by-length", baseMs: 3000, perCharMs: 30, capMs: 6000 } as const;

describe("delayMs", () => {
  test("none is zero", () => expect(delayMs({ kind: "none" }, "hello")).toBe(0));
  test("fixed ignores the text", () =>
    expect(delayMs({ kind: "fixed", ms: 1500 }, "hello")).toBe(1500));
  test("by length adds per character", () => expect(delayMs(blame, "hello")).toBe(3150));
  test("an empty message gets the base", () => expect(delayMs(blame, "")).toBe(3000));
  test("caps long text", () => expect(delayMs(blame, "a".repeat(10_000))).toBe(6000));
  test("counts characters as people see them", () => {
    expect(delayMs(blame, "👍")).toBe(3030);
    expect(delayMs(blame, "你好")).toBe(3060);
    // One family, made of five code points.
    expect(delayMs(blame, "👨‍👩‍👧")).toBe(3030);
    // One flag, made of two.
    expect(delayMs(blame, "🇨🇦")).toBe(3030);
    // An e and a separate accent, which show as one letter.
    expect(delayMs(blame, "e\u0301")).toBe(3030);
  });
});

describe("arrivalTime", () => {
  const t = (ms: number) => new Date(ms);
  test("with nothing ahead, sent time plus delay", () =>
    expect(arrivalTime(t(1000), 3000, null)).toEqual(t(4000)));
  test("a short message waits for a long one ahead of it", () =>
    expect(arrivalTime(t(2000), 3000, t(7000))).toEqual(t(7000)));
  test("a message well behind keeps its own time", () =>
    expect(arrivalTime(t(9000), 3000, t(7000))).toEqual(t(12000)));
});
