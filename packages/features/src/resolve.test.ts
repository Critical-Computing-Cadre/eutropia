import { definitionSchema } from "@eutropia/core";
import { expect, test } from "vitest";
import { resolveFeatures } from "./resolve.ts";

function study(platform: unknown, b: unknown = {}) {
  return definitionSchema.parse({
    name: "s",
    title: "S",
    platform,
    seats: [{ key: "a" }, { key: "b", features: b }],
    channels: [{ key: "main" }],
  });
}

test("with nothing said, a seat gets the template's features", () => {
  expect(resolveFeatures(study({}), "a")).toEqual({
    typingIndicator: true,
    onlineStatus: true,
    timer: true,
    messageLabels: true,
    suggestions: false,
    readMarks: false,
    reactions: false,
    replies: false,
    forward: false,
  });
});

test("Messenger has typing, ticks, reactions, replies and forwarding, and no timer or online", () => {
  expect(resolveFeatures(study({ template: "messenger" }), "a")).toEqual({
    typingIndicator: true,
    onlineStatus: false,
    timer: false,
    messageLabels: true,
    suggestions: false,
    readMarks: true,
    reactions: true,
    replies: true,
    forward: true,
  });
});

test("a cell can turn one of Messenger's features off", () => {
  const made = definitionSchema.parse({
    name: "s",
    title: "S",
    platform: { template: "messenger" },
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    design: {
      factors: [
        {
          key: "react",
          levels: [{ key: "on" }, { key: "off", features: { reactions: false } }],
        },
      ],
    },
  });
  const off = { key: "off", levels: { react: "off" } };
  expect(resolveFeatures(made, "a", off).reactions).toBe(false);
  expect(resolveFeatures(made, "a", off).forward).toBe(true);
});

test("the study overrides the template", () => {
  const made = study({ features: { timer: false } });
  expect(resolveFeatures(made, "a").timer).toBe(false);
  expect(resolveFeatures(made, "a").typingIndicator).toBe(true);
});

test("the seat overrides the study, for that seat only", () => {
  const made = study({ features: { timer: false, onlineStatus: false } }, { timer: true });
  expect(resolveFeatures(made, "b")).toMatchObject({ timer: true, onlineStatus: false });
  expect(resolveFeatures(made, "a").timer).toBe(false);
});

test("a seat the study doesn't have is a mistake in the code, and throws", () => {
  expect(() => resolveFeatures(study({}), "c")).toThrow("no seat");
});

function designed(b: unknown = {}) {
  return definitionSchema.parse({
    name: "s",
    title: "S",
    seats: [{ key: "a" }, { key: "b", features: b }],
    channels: [{ key: "main" }],
    design: {
      factors: [
        {
          key: "labels",
          levels: [{ key: "shown" }, { key: "hidden", features: { messageLabels: false } }],
        },
        {
          key: "clock",
          levels: [{ key: "both" }, { key: "one", seats: { b: { features: { timer: false } } } }],
        },
      ],
    },
  });
}
const cell = (labels: string, clock: string) => ({
  key: `${labels}.${clock}`,
  levels: { labels, clock },
});

test("a level changes a feature for everyone in the world", () => {
  const made = designed();
  expect(resolveFeatures(made, "a", cell("hidden", "both")).messageLabels).toBe(false);
  expect(resolveFeatures(made, "b", cell("hidden", "both")).messageLabels).toBe(false);
  expect(resolveFeatures(made, "a", cell("shown", "both")).messageLabels).toBe(true);
});

test("a level's setting for one seat changes that seat only", () => {
  const made = designed();
  expect(resolveFeatures(made, "b", cell("shown", "one")).timer).toBe(false);
  expect(resolveFeatures(made, "a", cell("shown", "one")).timer).toBe(true);
});

test("a seat's own setting beats a level's setting for everyone", () => {
  const made = designed({ messageLabels: true });
  expect(resolveFeatures(made, "b", cell("hidden", "both")).messageLabels).toBe(true);
  expect(resolveFeatures(made, "a", cell("hidden", "both")).messageLabels).toBe(false);
});

test("a level's setting for a seat beats the seat's own", () => {
  const made = designed({ timer: true });
  expect(resolveFeatures(made, "b", cell("shown", "one")).timer).toBe(false);
  expect(resolveFeatures(made, "b", cell("shown", "both")).timer).toBe(true);
});

test("with no cell given, the design changes nothing", () => {
  expect(resolveFeatures(designed(), "b").timer).toBe(true);
});

test("a cell with a level the study doesn't have is a mistake in the code, and throws", () => {
  expect(() => resolveFeatures(designed(), "a", cell("blue", "both"))).toThrow("no level");
});

function withRounds() {
  const view = { start: [0.1, 0.9], landmarks: [{ name: "Old Mill", at: [0.3, 0.7] }] };
  const set = { giver: { ...view, finish: [0.9, 0.1], route: [[0.1, 0.9]] }, follower: view };
  const round = (more: object = {}) => ({ map: "one", ...more });
  return definitionSchema.parse({
    name: "s",
    title: "S",
    seats: [{ key: "a" }, { key: "b" }],
    roles: ["giver", "follower"],
    channels: [{ key: "main" }],
    tasks: { map: { kind: "map", sets: { one: set } } },
    design: {
      factors: [
        {
          key: "cell",
          levels: [
            {
              key: "x",
              rounds: {
                "1": round(),
                "2": round({ features: { timer: false } }),
                "3": round({ seats: { b: { features: { typingIndicator: false } } } }),
              },
            },
            { key: "y", rounds: { "1": round(), "2": round(), "3": round() } },
          ],
        },
      ],
    },
    flow: [
      { key: "lobby", step: "lobby" },
      {
        key: "round",
        step: "rounds",
        channel: "main",
        seconds: 60,
        task: "map",
        count: 3,
        finish: "follower",
      },
      { key: "done", step: "end", blocks: [] },
    ],
  });
}
const x = { key: "x", levels: { cell: "x" } };

test("a level's round changes a feature for one seat, in that round only", () => {
  const made = withRounds();
  expect(resolveFeatures(made, "b", x, 3).typingIndicator).toBe(false);
  expect(resolveFeatures(made, "a", x, 3).typingIndicator).toBe(true);
  expect(resolveFeatures(made, "b", x, 1).typingIndicator).toBe(true);
  expect(resolveFeatures(made, "b", x).typingIndicator).toBe(true);
});

test("a level's round changes a feature for everyone, and the round's seat setting comes last", () => {
  const made = withRounds();
  expect(resolveFeatures(made, "a", x, 2).timer).toBe(false);
  expect(resolveFeatures(made, "b", x, 2).timer).toBe(false);
  expect(resolveFeatures(made, "a", { key: "y", levels: { cell: "y" } }, 2).timer).toBe(true);
});
