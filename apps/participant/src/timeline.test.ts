import type { Item } from "@eutropia/core";
import { expect, test } from "vitest";
import { addItem, addMine, emptyTimeline, markFailed, unsent } from "./timeline.ts";

function item(seq: number, fromRole: string, text: string, clientId: string | null = null): Item {
  return {
    seq,
    kind: "delivery",
    delivery: {
      messageId: `m${seq}`,
      clientId,
      fromRole,
      channelKey: "main",
      text,
      label: null,
      sentAt: "2026-01-01T00:00:00.000Z",
      deliverAt: "2026-01-01T00:00:00.000Z",
    },
  };
}

test("my message shows at once, as sending", () => {
  const t = addMine(emptyTimeline, "c1", "hello");
  expect(t.bubbles).toEqual([
    { key: "c1", mine: true, text: "hello", label: null, state: "sending" },
  ]);
  expect(unsent(t)).toEqual([{ clientId: "c1", text: "hello" }]);
});

test("my own item marks it shown, without adding a bubble", () => {
  let t = addMine(emptyTimeline, "c1", "hello");
  t = addItem(t, item(1, "a", "hello", "c1"), "a");
  expect(t.bubbles).toEqual([
    { key: "c1", mine: true, text: "hello", label: null, state: "shown" },
  ]);
  expect(t.lastSeq).toBe(1);
  expect(unsent(t)).toEqual([]);
});

test("a partner's item adds a bubble", () => {
  const t = addItem(emptyTimeline, item(1, "b", "hi"), "a");
  expect(t.bubbles).toEqual([{ key: "m1", mine: false, text: "hi", label: null, state: "shown" }]);
});

test("the same item twice adds one bubble", () => {
  let t = addItem(emptyTimeline, item(1, "b", "hi"), "a");
  t = addItem(t, item(1, "b", "hi"), "a");
  expect(t.bubbles).toHaveLength(1);
});

test("an item numbered at or below the last one seen is ignored", () => {
  let t = addItem(emptyTimeline, item(5, "b", "five"), "a");
  t = addItem(t, item(3, "b", "three"), "a");
  expect(t.bubbles.map((bubble) => bubble.text)).toEqual(["five"]);
  expect(t.lastSeq).toBe(5);
});

test("my earlier messages come back after a reload, as mine", () => {
  // After a reload nothing is "sending", so my own item has no bubble to match.
  const t = addItem(emptyTimeline, item(1, "a", "from before", "c9"), "a");
  expect(t.bubbles).toEqual([
    { key: "c9", mine: true, text: "from before", label: null, state: "shown" },
  ]);
});

test("a message still sending stays below everything that has arrived", () => {
  let t = addMine(emptyTimeline, "c1", "mine, slow");
  t = addItem(t, item(1, "b", "theirs"), "a");
  expect(t.bubbles.map((bubble) => bubble.text)).toEqual(["theirs", "mine, slow"]);
  t = addItem(t, item(2, "a", "mine, slow", "c1"), "a");
  expect(t.bubbles.map((bubble) => bubble.text)).toEqual(["theirs", "mine, slow"]);
  expect(t.bubbles.every((bubble) => bubble.state === "shown")).toBe(true);
});

test("a message the server refused is marked, and isn't sent again", () => {
  let t = addMine(emptyTimeline, "c1", "refused");
  t = addMine(t, "c2", "fine");
  t = markFailed(t, "c1");
  expect(t.bubbles.map((bubble) => bubble.state)).toEqual(["failed", "sending"]);
  expect(unsent(t)).toEqual([{ clientId: "c2", text: "fine" }]);
  expect(markFailed(t, "nobody")).toEqual(t);
});
