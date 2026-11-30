import { expect, test } from "vitest";
import { cellAt, cells } from "./design.ts";
import { definitionSchema } from "./study.ts";

const base = {
  name: "day-out",
  title: "Plan a day out",
  seats: [{ key: "a" }, { key: "b" }],
  channels: [{ key: "main" }],
};

const factors = [
  {
    key: "labels",
    levels: [{ key: "shown" }, { key: "hidden", features: { messageLabels: false } }],
  },
  {
    key: "clock",
    levels: [{ key: "both" }, { key: "one", seats: { b: { features: { timer: false } } } }],
  },
];

const study = (fill?: unknown) => definitionSchema.parse({ ...base, design: { factors, fill } });

test("factors are crossed into cells, the first factor changing slowest", () => {
  expect(cells(study())).toEqual([
    { key: "shown.both", levels: { labels: "shown", clock: "both" } },
    { key: "shown.one", levels: { labels: "shown", clock: "one" } },
    { key: "hidden.both", levels: { labels: "hidden", clock: "both" } },
    { key: "hidden.one", levels: { labels: "hidden", clock: "one" } },
  ]);
});

test("a study with no design has one cell, called all", () => {
  const plain = definitionSchema.parse(base);
  expect(cells(plain)).toEqual([{ key: "all", levels: {} }]);
  expect(cellAt(plain, 7, 123)).toEqual({ key: "all", levels: {} });
});

test("with nothing said about filling, cells are filled at random", () => {
  expect(study().design?.fill).toEqual({ kind: "random" });
});

test("in blocks, every block holds each cell equally often", () => {
  const blocked = study({ kind: "blocks", size: 8 });
  for (let block = 0; block < 5; block++) {
    const keys = Array.from({ length: 8 }, (_, i) => cellAt(blocked, 42, block * 8 + i).key);
    expect(keys.toSorted()).toEqual(
      ["hidden.both", "hidden.both", "hidden.one", "hidden.one"].concat([
        "shown.both",
        "shown.both",
        "shown.one",
        "shown.one",
      ]),
    );
  }
});

test("blocks aren't all in the same order, and a different seed gives a different order", () => {
  const blocked = study({ kind: "blocks", size: 4 });
  const order = (seed: number, block: number) =>
    Array.from({ length: 4 }, (_, i) => cellAt(blocked, seed, block * 4 + i).key).join(" ");
  const ofSeed = (seed: number) => Array.from({ length: 10 }, (_, b) => order(seed, b));
  expect(new Set(ofSeed(42)).size).toBeGreaterThan(1);
  expect(ofSeed(42)).not.toEqual(ofSeed(43));
});

test("the same seed and position always give the same cell", () => {
  for (const fill of [{ kind: "blocks", size: 4 }, { kind: "random" }]) {
    const made = study(fill);
    for (let position = 0; position < 50; position++) {
      expect(cellAt(made, 99, position)).toEqual(cellAt(made, 99, position));
    }
  }
});

test("at random, each cell comes up about as often as the others", () => {
  const made = study({ kind: "random" });
  const counts = new Map<string, number>();
  for (let position = 0; position < 4000; position++) {
    const { key } = cellAt(made, 2026, position);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  expect([...counts.keys()].toSorted()).toEqual(
    cells(made)
      .map((cell) => cell.key)
      .toSorted(),
  );
  for (const count of counts.values()) {
    expect(count).toBeGreaterThan(900);
    expect(count).toBeLessThan(1100);
  }
});

test("at random, two seeds don't give the same run of cells", () => {
  const made = study({ kind: "random" });
  const run = (seed: number) =>
    Array.from({ length: 40 }, (_, position) => cellAt(made, seed, position).key).join(" ");
  expect(run(1)).not.toBe(run(2));
});

test("a position can't be negative or a fraction", () => {
  expect(() => cellAt(study(), 1, -1)).toThrow("position");
  expect(() => cellAt(study(), 1, 1.5)).toThrow("position");
});
