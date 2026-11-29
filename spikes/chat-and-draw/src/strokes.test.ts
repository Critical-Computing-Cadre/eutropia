import assert from "node:assert/strict";
import { test } from "node:test";
import { begin, clear, empty, extend, toFraction, undo } from "./strokes.ts";

const p = (x: number, y: number, t = 0) => ({ x, y, t });

test("begin starts a new stroke", () => {
  const d = begin(begin(empty, p(0.1, 0.1)), p(0.5, 0.5));
  assert.equal(d.strokes.length, 2);
});
test("extend adds to the last stroke only", () => {
  const d = extend(begin(begin(empty, p(0.1, 0.1)), p(0.5, 0.5)), p(0.6, 0.6, 16));
  assert.deepEqual(
    d.strokes.map((s) => s.length),
    [1, 2],
  );
});
test("extend with no stroke begun starts one", () => {
  assert.equal(extend(empty, p(0.2, 0.2)).strokes.length, 1);
});
test("undo removes the last stroke, and does nothing when empty", () => {
  assert.equal(undo(begin(empty, p(0.1, 0.1))).strokes.length, 0);
  assert.equal(undo(empty).strokes.length, 0);
});
test("clear removes everything", () => {
  assert.equal(clear(begin(empty, p(0.1, 0.1))).strokes.length, 0);
});
test("functions don't change what they're given", () => {
  const d = begin(empty, p(0.1, 0.1));
  extend(d, p(0.2, 0.2));
  assert.equal(d.strokes[0]?.length, 1);
});
test("toFraction scales and clamps", () => {
  assert.deepEqual(toFraction(50, 100, 200, 400), { x: 0.25, y: 0.25 });
  assert.deepEqual(toFraction(-10, 500, 200, 400), { x: 0, y: 1 });
});
