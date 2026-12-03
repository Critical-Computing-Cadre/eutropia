import { expect, test } from "vitest";
import { deceptionOf, labelFor, mediatorRuns, stateAhead, stateFor } from "./channels.ts";
import type { Cell } from "./design.ts";
import { definitionSchema, type StudyDefinition } from "./study.ts";

// A small map task, laid out as the example one is: the rewriter first in a-1, plain first in c-1.
const view = { start: [0.1, 0.9], landmarks: [{ name: "Old Mill", at: [0.3, 0.7] }] };
const set = { giver: { ...view, finish: [0.9, 0.1], route: [[0.1, 0.9]] }, follower: view };
const told = [{ kind: "paragraph", spans: [{ text: "Told." }] }];
const level = (key: string, first: string, second: string) => ({
  key,
  rounds: {
    "0": { state: first },
    "1": { map: "one", state: first },
    "2": { map: "one", state: first },
    "3": { map: "one", state: second },
    "4": { map: "one", state: second },
  },
});
const check = (key: string) => ({
  key,
  step: "check",
  channel: "main",
  text: "Can the rewriter change messages?",
  options: [
    { key: "both", text: "Both" },
    { key: "neither", text: "Neither" },
  ],
  answers: { plain: "neither", rewriter: "both" },
});

const study: StudyDefinition = definitionSchema.parse({
  name: "map",
  title: "Map",
  seats: [{ key: "a" }, { key: "b" }],
  roles: ["giver", "follower"],
  channels: [
    {
      key: "main",
      states: {
        plain: {
          label: "Spell-checked by AI",
          telling: told,
          announcement: told,
          claims: ["spell"],
        },
        rewriter: {
          label: "Spell-checked and passed through the AI rewriter",
          telling: told,
          announcement: told,
          claims: ["spell", "rewriter"],
          mediators: ["suggest"],
        },
      },
    },
    { key: "side", label: "Side chat" },
  ],
  mediators: [{ kind: "suggested-replies", key: "suggest", channel: "main", list: ["Ok"] }],
  tasks: { map: { kind: "map", sets: { one: set } } },
  design: {
    factors: [
      {
        key: "cell",
        levels: [level("a-1", "rewriter", "plain"), level("c-1", "plain", "rewriter")],
      },
    ],
  },
  tellings: { debrief: "debrief" },
  flow: [
    { key: "lobby", step: "lobby" },
    { key: "channel-1", step: "telling", channel: "main" },
    check("check-1"),
    {
      key: "round",
      step: "rounds",
      channel: "main",
      seconds: 60,
      task: "map",
      practice: { map: "one" },
      count: 4,
      finish: "follower",
      before: {
        "3": [
          { key: "channel-2", step: "telling", channel: "main", announce: true },
          check("check-2"),
        ],
      },
    },
    { key: "debrief", step: "page", blocks: [] },
    { key: "done", step: "end", blocks: [] },
  ],
});

const cell = (key: string): Cell => ({ key, levels: { cell: key } });
const stage = (key: string) => {
  const found = study.flow.find((candidate) => candidate.key === key);
  if (!found) throw new Error(`expected ${key}`);
  return found;
};

test("a round's state comes from the cell, the practice's too", () => {
  expect(stateFor(study, cell("a-1"), stage("round-3"))).toBe("plain");
  expect(stateFor(study, cell("a-1"), stage("round-0"))).toBe("rewriter");
  expect(stateFor(study, cell("c-1"), stage("round-0"))).toBe("plain");
});

test("a channel without states has no state", () => {
  const plain = definitionSchema.parse({
    name: "chat",
    title: "Chat",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
  });
  const chat = plain.flow.find((candidate) => candidate.step === "activity");
  if (!chat) throw new Error("expected a chat");
  expect(stateFor(plain, { key: "all", levels: {} }, chat)).toBeNull();
});

test("a round on a channel with states that the cell gives no state is a mistake in the code", () => {
  expect(() => stateFor(study, cell("z-9"), stage("round-1"))).toThrow("no state");
});

test("the state ahead is the state of the next round on the channel", () => {
  expect(stateAhead(study, cell("a-1"), "check-1", "main")).toBe("rewriter");
  expect(stateAhead(study, cell("c-1"), "check-1", "main")).toBe("plain");
  expect(stateAhead(study, cell("a-1"), "channel-2", "main")).toBe("plain");
  expect(stateAhead(study, cell("c-1"), "channel-2", "main")).toBe("rewriter");
});

test("there's no state ahead after the last round, or on a channel without states", () => {
  expect(stateAhead(study, cell("a-1"), "debrief", "main")).toBeNull();
  expect(stateAhead(study, cell("a-1"), "lobby", "side")).toBeNull();
});

test("the state ahead of a stage that isn't in the flow is a mistake in the code", () => {
  expect(() => stateAhead(study, cell("a-1"), "nowhere", "main")).toThrow("no stage nowhere");
});

test("a label is the state's, or the channel's own", () => {
  expect(labelFor(study, "main", "plain")).toBe("Spell-checked by AI");
  expect(labelFor(study, "main", "rewriter")).toBe(
    "Spell-checked and passed through the AI rewriter",
  );
  expect(labelFor(study, "side", null)).toBe("Side chat");
});

test("a mediator runs on a channel without states, and otherwise only where its state lists it", () => {
  expect(mediatorRuns(study, undefined, "side", null)).toBe(true);
  expect(mediatorRuns(study, "suggest", "main", "rewriter")).toBe(true);
  expect(mediatorRuns(study, "suggest", "main", "plain")).toBe(false);
});

test("deception is each claim that doesn't run, and hiding an AI partner", () => {
  expect(deceptionOf(study)).toEqual([
    'channels.main.states.plain tells people "spell" runs, and it doesn\'t',
    'channels.main.states.rewriter tells people "spell" runs, and it doesn\'t',
    'channels.main.states.rewriter tells people "rewriter" runs, and it doesn\'t',
  ]);
  const hidden = { ...study, tellings: { ...study.tellings, partnerIsAgent: "hidden" as const } };
  expect(deceptionOf(hidden)).toContain(
    "tellings.partnerIsAgent is hidden: people won't be told their partner is an AI. That is deception, and needs your IRB's approval.",
  );
});
