import { expect, test } from "vitest";
import { clientMessageSchema, flowViewSchema, MAX_MESSAGE_LENGTH } from "./protocol.ts";

test("hello needs the number to pick up from", () => {
  expect(clientMessageSchema.safeParse({ type: "hello", session: "s" }).success).toBe(false);
  expect(clientMessageSchema.safeParse({ type: "hello", session: "s", after: 0 }).success).toBe(
    true,
  );
});

test("a message over the limit is refused", () => {
  const send = { type: "send", channel: "main", clientId: "1" };
  const atLimit = { ...send, text: "x".repeat(MAX_MESSAGE_LENGTH) };
  const over = { ...send, text: "x".repeat(MAX_MESSAGE_LENGTH + 1) };
  expect(MAX_MESSAGE_LENGTH).toBe(100_000);
  expect(clientMessageSchema.safeParse(atLimit).success).toBe(true);
  expect(clientMessageSchema.safeParse(over).success).toBe(false);
});

test("an unknown kind of message is refused", () => {
  expect(clientMessageSchema.safeParse({ type: "shout", text: "hi" }).success).toBe(false);
});

test("a client can't send its own clock", () => {
  const withClock = { type: "send", channel: "main", clientId: "1", text: "hi", sentAt: "now" };
  expect(clientMessageSchema.safeParse(withClock).success).toBe(false);
});

test("a message with nothing in it, or a character that can't be stored, is refused", () => {
  const send = { type: "send", channel: "main", clientId: "1" };
  expect(clientMessageSchema.safeParse({ ...send, text: "" }).success).toBe(false);
  expect(clientMessageSchema.safeParse({ ...send, text: "  \n " }).success).toBe(false);
  expect(clientMessageSchema.safeParse({ ...send, text: "a\u0000b" }).success).toBe(false);
  expect(clientMessageSchema.safeParse({ ...send, text: " ok " }).success).toBe(true);
});

test("declining names the stage it was pressed on", () => {
  expect(clientMessageSchema.safeParse({ type: "decline", stage: "consent" }).success).toBe(true);
  expect(clientMessageSchema.safeParse({ type: "decline" }).success).toBe(false);
});

test("a page says whether it has a decline button, and an end says how it ended", () => {
  const at = { key: "k", step: 1, of: 2 };
  const page = { ...at, kind: "page", blocks: [], button: "I agree", decline: "I don't agree" };
  expect(flowViewSchema.parse(page)).toEqual(page);
  expect(flowViewSchema.safeParse({ ...page, decline: undefined }).success).toBe(false);

  const end = {
    ...at,
    kind: "end",
    blocks: [],
    ending: "finished",
    completion: { code: "ABC", url: "https://example.org/c?cc=ABC" },
    returnSubmission: false,
  };
  expect(flowViewSchema.parse(end)).toEqual(end);
  expect(flowViewSchema.parse({ ...end, completion: null })).toMatchObject({ completion: null });
  expect(flowViewSchema.safeParse({ ...end, ending: "vanished" }).success).toBe(false);
});
