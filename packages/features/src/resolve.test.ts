import { definitionSchema } from "@eutropia/core";
import { expect, test } from "vitest";
import { resolveFeatures } from "./resolve.ts";

function study(platform: unknown, b: unknown = {}) {
  return definitionSchema.parse({
    name: "s",
    title: "S",
    platform,
    seats: [{ role: "a" }, { role: "b", features: b }],
    channels: [{ key: "main" }],
  });
}

test("with nothing said, a seat gets the template's features", () => {
  expect(resolveFeatures(study({}), "a")).toEqual({
    typingIndicator: true,
    onlineStatus: true,
    timer: true,
    messageLabels: true,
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

test("a role the study doesn't have is a mistake in the code, and throws", () => {
  expect(() => resolveFeatures(study({}), "c")).toThrow("no seat");
});
