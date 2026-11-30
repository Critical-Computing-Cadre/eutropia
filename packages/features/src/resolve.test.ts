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
  });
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
