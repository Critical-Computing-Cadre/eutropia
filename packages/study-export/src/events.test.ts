import { eventPayloadSchemas } from "@eutropia/core";
import { expect, test } from "vitest";
import { EVENT_MEANINGS } from "./events.ts";

test("the codebook says what every kind of event means", () => {
  expect(Object.keys(EVENT_MEANINGS).toSorted()).toEqual(
    Object.keys(eventPayloadSchemas).toSorted(),
  );
});
