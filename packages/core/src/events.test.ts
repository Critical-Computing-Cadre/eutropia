import { expect, test } from "vitest";
import { eventPayloadSchemas } from "./events.ts";

const ids = {
  messageId: "5b0c4a0e-1f0a-4c57-9a3b-0d6d5c1e2f3a",
  channelId: "9a1d2c3b-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
};

test("a sent message is logged by its length", () => {
  const payload = { ...ids, length: 12 };
  expect(eventPayloadSchemas["message.sent"].parse(payload)).toEqual(payload);
});

test("message text is never copied into the log", () => {
  const withText = { ...ids, length: 12, text: "hello there!" };
  expect(eventPayloadSchemas["message.sent"].safeParse(withText).success).toBe(false);
});

test("every event type has a schema", () => {
  expect(Object.keys(eventPayloadSchemas).sort()).toEqual([
    "activity.ended",
    "activity.started",
    "answers.submitted",
    "delivery.created",
    "delivery.released",
    "link.opened",
    "message.sent",
    "seat.connected",
    "seat.disconnected",
    "session.started",
    "stage.entered",
    "study.imported",
    "typing.started",
    "typing.stopped",
    "world.created",
  ]);
});

test("what someone answered is never copied into the log", () => {
  const withValues = { stage: "after", questions: ["more"], values: { more: "my own words" } };
  expect(eventPayloadSchemas["answers.submitted"].safeParse(withValues).success).toBe(false);
});
