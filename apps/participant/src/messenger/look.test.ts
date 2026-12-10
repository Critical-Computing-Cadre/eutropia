import { expect, test } from "vitest";
import {
  clockOf,
  membersLine,
  quoteOf,
  quoteWords,
  runsOf,
  tickState,
  unreadAfter,
} from "./look.ts";

test("a member's run of bubbles shows their name on the first and their avatar by the last", () => {
  const from = (seat: string | null, mine = false) => ({ from: seat, mine });
  expect(
    runsOf([from("m1"), from("m1"), from("m2"), from(null, true), from("m1"), from("m1")]),
  ).toEqual([
    { first: true, last: false },
    { first: false, last: true },
    { first: true, last: true },
    // Your own messages break a run, and aren't part of one.
    { first: true, last: true },
    { first: true, last: false },
    { first: false, last: true },
  ]);
  expect(runsOf([])).toEqual([]);
});

test("a message's time is the phone's clock, as an app shows it", () => {
  const sent = new Date(2026, 11, 9, 19, 40).toISOString();
  expect(clockOf(sent)).toBe("7:40 pm");
  expect(clockOf(new Date(2026, 11, 9, 0, 5).toISOString())).toBe("12:05 am");
  // A message still on its way has no time yet.
  expect(clockOf(null)).toBe("");
});

test("the header names the members, then you", () => {
  const cast = { m1: { name: "Priya Sharma" }, m2: { name: "Arjun" }, m3: { name: "Neha" } };
  expect(membersLine(cast, "You")).toBe("Priya, Arjun, Neha, You");
});

test("the unread count is what arrived since the person scrolled up, from others only", () => {
  const bubbles = [
    { key: "a", mine: false },
    { key: "b", mine: false },
    { key: "c", mine: true },
    { key: "d", mine: false },
  ];
  // At the bottom, nothing is unread.
  expect(unreadAfter(bubbles, null)).toEqual({ count: 0, first: null });
  // Scrolled up after "a": b and d are unread; your own c isn't.
  expect(unreadAfter(bubbles, "a")).toEqual({ count: 2, first: "b" });
  expect(unreadAfter(bubbles, "d")).toEqual({ count: 0, first: null });
});

test("a message's ticks follow the server's clock: sent, then delivered, then read", () => {
  const ticks = { deliveredAt: "2026-01-01T00:00:03.000Z", readAt: "2026-01-01T00:00:08.000Z" };
  // The server said it was 00:00:00 when the app's steady clock read 1000.
  const at = (ms: number) => tickState(ticks, "2026-01-01T00:00:00.000Z", 1000, 1000 + ms);
  expect(at(0)).toEqual({ state: "sent", nextInMs: 3000 });
  expect(at(3000)).toEqual({ state: "delivered", nextInMs: 5000 });
  expect(at(9000)).toEqual({ state: "read", nextInMs: null });
  // Never read: delivered for good.
  expect(tickState({ ...ticks, readAt: null }, "2026-01-01T00:00:00.000Z", 1000, 9000)).toEqual({
    state: "delivered",
    nextInMs: null,
  });
});

test("a quote shows its words; a card's, its title; a picture with none, that it's a photo", () => {
  const card = {
    title: "Fees waived",
    line: "",
    site: "Check Desk",
    imageUrl: null,
    article: null,
  };
  const image = { url: "/media/v1/ai" };
  const quoted = (text: string, content: Parameters<typeof quoteOf>[0]["content"]) =>
    quoteOf({ messageId: "m", from: "m1", text, content });
  expect(quoted("did you see?", null)).toEqual({
    messageId: "m",
    fromSeat: "m1",
    text: "did you see?",
    kind: "text",
  });
  expect(quoted("", { image: null, card, marks: [] })).toMatchObject({
    text: "Fees waived",
    kind: "card",
  });
  expect(quoted("", { image, card: null, marks: [] })).toMatchObject({ text: "", kind: "image" });
  expect(quoteWords({ text: "", kind: "image" }, "Photo")).toBe("📷 Photo");
  expect(quoteWords({ text: "see this", kind: "image" }, "Photo")).toBe("📷 see this");
  expect(quoteWords({ text: "Fees waived", kind: "card" }, "Photo")).toBe("Fees waived");
});
