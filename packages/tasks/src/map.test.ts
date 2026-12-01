import { describe, expect, test } from "vitest";
import {
  finalPath,
  landmarkNames,
  type MapView,
  mapSetSchema,
  type Point,
  resample,
  type Stroke,
  scoreMap,
  strokeSchema,
} from "./map.ts";

const line = (...points: Point[]): Stroke => ({ kind: "line", points });

const giver: MapView = {
  start: [0.1, 0.5],
  finish: [0.9, 0.5],
  route: [
    [0.1, 0.5],
    [0.9, 0.5],
  ],
  landmarks: [{ name: "lighthouse", at: [0.5, 0.2] }],
};

describe("finalPath", () => {
  test("undo after two lines leaves the first", () => {
    const first = line([0, 0], [0.5, 0.5]);
    const strokes: Stroke[] = [first, line([0.5, 0.5], [1, 1]), { kind: "undo" }];
    expect(finalPath(strokes)).toEqual([
      [0, 0],
      [0.5, 0.5],
    ]);
  });

  test("clear then a line leaves only that line", () => {
    const strokes: Stroke[] = [
      line([0, 0], [0.2, 0.2]),
      { kind: "clear" },
      line([0.3, 0.3], [0.4, 0.4]),
    ];
    expect(finalPath(strokes)).toEqual([
      [0.3, 0.3],
      [0.4, 0.4],
    ]);
  });

  test("joins the remaining lines in order", () => {
    expect(finalPath([line([0, 0], [0.1, 0.1]), line([0.1, 0.1], [0.2, 0.2])])).toHaveLength(4);
  });

  test("undo with nothing to undo does nothing", () => {
    expect(finalPath([{ kind: "undo" }])).toEqual([]);
  });
});

describe("scoreMap", () => {
  test("the route itself reaches the finish with no deviation", () => {
    const score = scoreMap(giver.route ?? [], giver);
    expect(score.reached).toBe(true);
    expect(score.deviationPct).toBeCloseTo(0, 6);
  });

  test("a path covering only the first half of the route still deviates", () => {
    const path: Point[] = [
      [0.1, 0.5],
      [0.5, 0.5],
    ];
    const { deviationPct } = scoreMap(path, giver);
    // Route to path: the far half is 0 to 0.4 away, averaging 0.1 of the width.
    expect(deviationPct).toBeGreaterThan(0);
    expect(deviationPct).toBeCloseTo(5, 0);
  });

  test("a path ending 0.06 from the finish is not reached", () => {
    const path: Point[] = [
      [0.1, 0.5],
      [0.84, 0.5],
    ];
    expect(scoreMap(path, giver).reached).toBe(false);
  });

  test("a path ending 0.04 from the finish is reached", () => {
    const path: Point[] = [
      [0.1, 0.5],
      [0.86, 0.5],
    ];
    expect(scoreMap(path, giver).reached).toBe(true);
  });

  test("a parallel path 0.1 away deviates by 10 percent", () => {
    const path: Point[] = [
      [0.1, 0.6],
      [0.9, 0.6],
    ];
    const { deviationPct } = scoreMap(path, giver);
    expect(deviationPct).toBeCloseTo(10, 2);
  });

  test("an empty path is not reached and has no deviation", () => {
    expect(scoreMap([], giver)).toEqual({ reached: false, deviationPct: null });
  });
});

describe("resample", () => {
  test("a two-point line gives 200 evenly spaced points", () => {
    const points = resample([
      [0, 0],
      [1, 0],
    ]);
    expect(points).toHaveLength(200);
    expect(points[0]).toEqual([0, 0]);
    expect(points[199]).toEqual([1, 0]);
    for (const [i, p] of points.entries()) expect(p[0]).toBeCloseTo(i / 199, 9);
  });
});

describe("strokeSchema", () => {
  test("accepts a line, undo and clear", () => {
    expect(strokeSchema.safeParse(line([0, 0], [1, 1])).success).toBe(true);
    expect(strokeSchema.safeParse({ kind: "undo" }).success).toBe(true);
    expect(strokeSchema.safeParse({ kind: "clear" }).success).toBe(true);
  });

  test("rejects a coordinate outside 0 to 1", () => {
    expect(strokeSchema.safeParse(line([0, 1.01])).success).toBe(false);
    expect(strokeSchema.safeParse(line([-0.01, 0])).success).toBe(false);
  });

  test("rejects more than 2000 points in a line", () => {
    const many = Array.from({ length: 2001 }, (): Point => [0.5, 0.5]);
    expect(strokeSchema.safeParse({ kind: "line", points: many }).success).toBe(false);
    expect(strokeSchema.safeParse({ kind: "line", points: many.slice(1) }).success).toBe(true);
  });
});

describe("landmarkNames", () => {
  test("lists the names on both maps without repeats", () => {
    const set = mapSetSchema.parse({
      giver,
      follower: {
        start: [0.1, 0.5],
        landmarks: [
          { name: "lighthouse", at: [0.5, 0.2] },
          { name: "mill", at: [0.3, 0.3] },
        ],
      },
    });
    expect(landmarkNames(set)).toEqual(["lighthouse", "mill"]);
  });
});
