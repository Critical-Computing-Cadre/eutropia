import type { MapView } from "@eutropia/tasks";
import { expect, test, vi } from "vitest";
import { finishHint, landmarksAlong, pathThrough, settledWithin } from "./player.ts";

const giver: MapView = {
  start: [0.1, 0.1],
  finish: [0.9, 0.9],
  route: [
    [0.1, 0.1],
    [0.3, 0.3],
    [0.6, 0.6],
    [0.9, 0.9],
  ],
  landmarks: [
    { name: "old mill", at: [0.62, 0.58] },
    { name: "well", at: [0.28, 0.31] },
    { name: "tower", at: [0.88, 0.86] },
    { name: "far barn", at: [0.1, 0.9] },
  ],
};

test("a giver names the landmarks nearest its route, in the route's order, each once", () => {
  expect(landmarksAlong(giver)).toEqual(["well", "old mill", "tower"]);
});

test("a follower draws through what it can see, and on to the finish it was told of", () => {
  const follower: MapView = {
    start: [0.1, 0.1],
    landmarks: [
      { name: "tower", at: [0.88, 0.86] },
      { name: "well", at: [0.28, 0.31] },
    ],
  };
  const heard = `Go past well and then old mill. Go past tower. ${finishHint(giver, "tower")}`;
  const path = pathThrough(follower, heard);
  expect(path.slice(0, 3)).toEqual([
    [0.1, 0.1],
    [0.28, 0.31],
    [0.88, 0.86],
  ]);
  const end = path.at(-1) ?? [0, 0];
  expect(end[0]).toBeCloseTo(0.9, 5);
  expect(end[1]).toBeCloseTo(0.9, 5);
});

test("told of nothing it can see, a follower still draws a short line from the start", () => {
  const path = pathThrough({ start: [0.5, 0.5], landmarks: [] }, "Go past the lake.");
  expect(path).toHaveLength(2);
  expect(path[0]).toEqual([0.5, 0.5]);
});

test("waiting for something or a time limit leaves no timer once it's done", async () => {
  vi.useFakeTimers();
  try {
    const done = settledWithin(Promise.resolve("done"), 15 * 60_000);
    await expect(done).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    const never = settledWithin(new Promise(() => {}), 1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(never).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
