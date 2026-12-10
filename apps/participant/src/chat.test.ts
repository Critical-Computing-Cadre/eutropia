import { type Features, type FlowView, interfaceTexts } from "@eutropia/core";
import { expect, test } from "vitest";
import { featuresIn, nameOf, statusOf } from "./chat.ts";
import type { Partner } from "./useSocket.ts";

const on: Features = {
  typingIndicator: true,
  onlineStatus: true,
  timer: true,
  messageLabels: true,
  suggestions: true,
};
const quiet: Features = { ...on, typingIndicator: false };

const round: Extract<FlowView, { kind: "activity" }> = {
  key: "round-1",
  step: 8,
  of: 30,
  kind: "activity",
  channel: "main",
  endsAt: null,
  round: { number: 1, practice: false, of: 4 },
  features: quiet,
  role: null,
  task: null,
};

const typing: Partner = { seat: "b", name: null, online: true, typing: true, agent: false };

test("in an activity, the round's features are used, not ready's", () => {
  expect(featuresIn(round, on)).toEqual(quiet);
  expect(featuresIn(undefined, on)).toEqual(on);
  expect(featuresIn(undefined, null)).toBeNull();
});

test("the chat hides typing when the round's features turn it off, though ready turned it on", () => {
  expect(statusOf([typing], featuresIn(round, on), interfaceTexts)).toBe("Online");
  expect(statusOf([typing], on, interfaceTexts)).toBe("Typing…");
  expect(statusOf([{ ...typing, online: false, typing: false }], on, interfaceTexts)).toBe(
    "Offline",
  );
});

test("the chat's header names one partner, by the study's name if it gave one, or a group", () => {
  expect(nameOf([typing], interfaceTexts)).toBe("Your partner");
  expect(nameOf([{ ...typing, name: "Sam" }], interfaceTexts)).toBe("Sam");
  expect(nameOf([typing, { ...typing, seat: "c" }], interfaceTexts)).toBe("Your group");
});
