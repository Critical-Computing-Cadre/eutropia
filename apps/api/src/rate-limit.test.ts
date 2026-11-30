import { expect, test } from "vitest";
import { createRateLimiter } from "./rate-limit.ts";

test("allows up to the limit in a window, then refuses", () => {
  const allow = createRateLimiter({ max: 3, windowMs: 1000 });
  expect([allow("a", 0), allow("a", 10), allow("a", 20)]).toEqual([true, true, true]);
  expect(allow("a", 30)).toBe(false);
});

test("allows again once the window has passed", () => {
  const allow = createRateLimiter({ max: 1, windowMs: 1000 });
  expect(allow("a", 0)).toBe(true);
  expect(allow("a", 999)).toBe(false);
  expect(allow("a", 1000)).toBe(true);
});

test("each key has its own count", () => {
  const allow = createRateLimiter({ max: 1, windowMs: 1000 });
  expect(allow("a", 0)).toBe(true);
  expect(allow("b", 0)).toBe(true);
  expect(allow("a", 1)).toBe(false);
});

test("a flood of made-up keys is refused, and doesn't shut out a key already known", () => {
  const allow = createRateLimiter({ max: 5, windowMs: 1000 });
  expect(allow("known", 0)).toBe(true);
  for (let i = 0; i < 9_999; i++) allow(`made-up-${i}`, 0);
  expect(allow("one-more", 1)).toBe(false);
  expect(allow("known", 1)).toBe(true);
  // When the window has passed, the old keys are cleared and there's room again.
  expect(allow("one-more", 1000)).toBe(true);
});
