import { MAX_POINTS_PER_LINE, type Point, type Stroke } from "@eutropia/tasks";
import { expect, test } from "vitest";
import { linesOf, simplify, thin, toPoint } from "./drawing.ts";

test("a position on the map becomes fractions of its width and height", () => {
  expect(toPoint(50, 25, 200, 100)).toEqual([0.25, 0.25]);
  expect(toPoint(200, 100, 200, 100)).toEqual([1, 1]);
});

test("a position off the map is clamped to its edge", () => {
  expect(toPoint(-10, 150, 200, 100)).toEqual([0, 1]);
  expect(toPoint(250, -1, 200, 100)).toEqual([1, 0]);
});

test("a map with no size yet gives the top left", () => {
  expect(toPoint(10, 10, 0, 0)).toEqual([0, 0]);
});

test("simplify drops points closer than the gap to the last one kept", () => {
  const points: Point[] = [
    [0, 0],
    [0.001, 0],
    [0.002, 0],
    [0.01, 0],
    [0.011, 0],
    [0.02, 0],
  ];
  expect(simplify(points, 0.005)).toEqual([
    [0, 0],
    [0.01, 0],
    [0.02, 0],
  ]);
});

test("simplify keeps both ends, however close", () => {
  const points: Point[] = [
    [0.5, 0.5],
    [0.5001, 0.5],
    [0.5002, 0.5],
  ];
  expect(simplify(points)).toEqual([
    [0.5, 0.5],
    [0.5002, 0.5],
  ]);
  expect(simplify([[0.1, 0.1]])).toEqual([[0.1, 0.1]]);
  expect(simplify([])).toEqual([]);
});

test("thin never gives more points than a line may have, and keeps the ends", () => {
  // A zigzag of 10,000 points, each more than the usual gap from the last.
  const many = Array.from({ length: 10_000 }, (_, i): Point => [i / 10_000, i % 2 === 0 ? 0 : 0.5]);
  const thinned = thin(many);
  expect(thinned.length).toBeLessThanOrEqual(MAX_POINTS_PER_LINE);
  expect(thinned[0]).toEqual(many[0]);
  expect(thinned.at(-1)).toEqual(many.at(-1));
});

test("thin leaves a short line as simplify does", () => {
  const points: Point[] = [
    [0, 0],
    [0.5, 0.5],
    [1, 1],
  ];
  expect(thin(points)).toEqual(points);
});

test("lines on the map follow undo and clear", () => {
  const a: Stroke = {
    kind: "line",
    points: [
      [0, 0],
      [0.1, 0.1],
    ],
  };
  const b: Stroke = {
    kind: "line",
    points: [
      [0.2, 0.2],
      [0.3, 0.3],
    ],
  };
  const c: Stroke = {
    kind: "line",
    points: [
      [0.4, 0.4],
      [0.5, 0.5],
    ],
  };
  expect(linesOf([a, b, { kind: "undo" }])).toEqual([a.points]);
  expect(linesOf([a, b, { kind: "clear" }, c])).toEqual([c.points]);
  expect(linesOf([{ kind: "undo" }])).toEqual([]);
});
