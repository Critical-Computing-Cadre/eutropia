import { expect, test } from "vitest";
import { clockOf, membersLine, runsOf, unreadAfter } from "./look.ts";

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
