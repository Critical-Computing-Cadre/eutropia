import type { Item } from "@eutropia/core";
import { expect, test } from "vitest";
import { addItem, addMine, emptyTimeline, inStage, markFailed, unsent } from "./timeline.ts";

function item(
  seq: number,
  fromSeat: string,
  text: string,
  clientId: string | null = null,
  stage: string | null = "chat",
): Item {
  return {
    seq,
    kind: "delivery",
    delivery: {
      messageId: `m${seq}`,
      clientId,
      fromSeat,
      channelKey: "main",
      stage,
      text,
      label: null,
      sentAt: "2026-01-01T00:00:00.000Z",
      deliverAt: "2026-01-01T00:00:00.000Z",
      kind: "text",
      content: null,
    },
  };
}

test("my message shows at once, as sending", () => {
  const t = addMine(emptyTimeline, "c1", "hello", "chat");
  expect(t.bubbles).toEqual([
    {
      key: "c1",
      mine: true,
      text: "hello",
      label: null,
      stage: "chat",
      state: "sending",
      kind: "text",
      content: null,
      messageId: null,
      from: null,
      sentAt: null,
      ticks: null,
      replyTo: null,
    },
  ]);
  expect(unsent(t)).toEqual([{ clientId: "c1", text: "hello", stage: "chat" }]);
});

test("my own item marks it shown, without adding a bubble", () => {
  let t = addMine(emptyTimeline, "c1", "hello", "chat");
  t = addItem(t, item(1, "a", "hello", "c1"), "a");
  expect(t.bubbles).toEqual([
    {
      key: "c1",
      mine: true,
      text: "hello",
      label: null,
      stage: "chat",
      state: "shown",
      kind: "text",
      content: null,
      messageId: "m1",
      from: "a",
      sentAt: "2026-01-01T00:00:00.000Z",
      ticks: null,
      replyTo: null,
    },
  ]);
  expect(t.lastSeq).toBe(1);
  expect(unsent(t)).toEqual([]);
});

test("a partner's item adds a bubble", () => {
  const t = addItem(emptyTimeline, item(1, "b", "hi"), "a");
  expect(t.bubbles).toEqual([
    {
      key: "m1",
      mine: false,
      text: "hi",
      label: null,
      stage: "chat",
      state: "shown",
      kind: "text",
      content: null,
      messageId: "m1",
      from: "b",
      sentAt: "2026-01-01T00:00:00.000Z",
      ticks: null,
      replyTo: null,
    },
  ]);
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
    {
      key: "c9",
      mine: true,
      text: "from before",
      label: null,
      stage: "chat",
      state: "shown",
      kind: "text",
      content: null,
      messageId: "m1",
      from: "a",
      sentAt: "2026-01-01T00:00:00.000Z",
      ticks: null,
      replyTo: null,
    },
  ]);
});

test("a message still sending stays below everything that has arrived", () => {
  let t = addMine(emptyTimeline, "c1", "mine, slow", "chat");
  t = addItem(t, item(1, "b", "theirs"), "a");
  expect(t.bubbles.map((bubble) => bubble.text)).toEqual(["theirs", "mine, slow"]);
  t = addItem(t, item(2, "a", "mine, slow", "c1"), "a");
  expect(t.bubbles.map((bubble) => bubble.text)).toEqual(["theirs", "mine, slow"]);
  expect(t.bubbles.every((bubble) => bubble.state === "shown")).toBe(true);
});

test("a message the server refused is marked, and isn't sent again", () => {
  let t = addMine(emptyTimeline, "c1", "refused", "chat");
  t = addMine(t, "c2", "fine", "chat");
  t = markFailed(t, "c1");
  expect(t.bubbles.map((bubble) => bubble.state)).toEqual(["failed", "sending"]);
  expect(unsent(t)).toEqual([{ clientId: "c2", text: "fine", stage: "chat" }]);
  expect(markFailed(t, "nobody")).toEqual(t);
});

test("only the messages of the stage on screen are shown", () => {
  let t = addItem(emptyTimeline, item(1, "b", "round one", null, "round-1"), "a");
  t = addItem(t, item(2, "b", "round two", null, "round-2"), "a");
  t = addMine(t, "c1", "mine in two", "round-2");
  expect(inStage(t, "round-2").map((bubble) => bubble.text)).toEqual(["round two", "mine in two"]);
  expect(inStage(t, "round-1").map((bubble) => bubble.text)).toEqual(["round one"]);
});

test("a message from before stages were kept shows in any stage", () => {
  let t = addItem(emptyTimeline, item(1, "b", "old", null, null), "a");
  t = addItem(t, item(2, "b", "new", null, "chat"), "a");
  expect(inStage(t, "chat").map((bubble) => bubble.text)).toEqual(["old", "new"]);
  expect(inStage(t, "other").map((bubble) => bubble.text)).toEqual(["old"]);
});

test("a message waiting to go again keeps the stage it was typed in", () => {
  // Typed in round 1, and still unsent when the app reconnects on round 2.
  let t = addMine(emptyTimeline, "c1", "typed in one", "round-1");
  t = addItem(t, item(1, "b", "round two", null, "round-2"), "a");
  expect(unsent(t)).toEqual([{ clientId: "c1", text: "typed in one", stage: "round-1" }]);
  // One kept before stages were says none.
  expect(unsent(addMine(emptyTimeline, "c2", "old", null))).toEqual([
    { clientId: "c2", text: "old" },
  ]);
});

test("an image keeps what it is and its address, so the chat can draw it", () => {
  const image = item(1, "b", "I asked an AI");
  image.delivery.kind = "image";
  image.delivery.content = { image: { url: "/media/v/ai" }, card: null, marks: ["forwarded"] };
  const t = addItem(emptyTimeline, image, "a");
  expect(t.bubbles[0]).toMatchObject({
    kind: "image",
    text: "I asked an AI",
    content: { image: { url: "/media/v/ai" }, marks: ["forwarded"] },
    messageId: "m1",
  });
});
