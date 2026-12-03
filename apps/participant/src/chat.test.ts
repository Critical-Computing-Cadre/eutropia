import type { Features, FlowView } from "@eutropia/core";
import { expect, test } from "vitest";
import { featuresIn, statusOf } from "./chat.ts";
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
  expect(statusOf([typing], featuresIn(round, on))).toBe("Online");
  expect(statusOf([typing], on)).toBe("Typing…");
  expect(statusOf([{ ...typing, online: false, typing: false }], on)).toBe("Offline");
});
