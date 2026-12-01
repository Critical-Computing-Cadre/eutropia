import { expect, test } from "vitest";
import { expandRounds, roleOf } from "./rounds.ts";
import { definitionSchema } from "./study.ts";

const view = { start: [0.1, 0.9], landmarks: [{ name: "Old Mill", at: [0.3, 0.7] }] };
const set = { giver: { ...view, finish: [0.9, 0.1], route: [[0.1, 0.9]] }, follower: view };

const page = (key: string) => ({ key, step: "page", blocks: [] });

const rounds = {
  key: "round",
  step: "rounds",
  channel: "main",
  seconds: 60,
  start: "together",
  task: "map",
  practice: { map: "practice" },
  count: 3,
  finish: "follower",
  before: { "2": [page("switch")] },
  after: [page("change"), { key: "score", step: "score" }],
};

const study = {
  name: "map-task",
  title: "Find the route",
  seats: [{ key: "a" }, { key: "b" }],
  roles: ["giver", "follower"],
  channels: [{ key: "main" }],
  tasks: { map: { kind: "map", sets: { practice: set, one: set } } },
  design: {
    factors: [
      {
        key: "cell",
        levels: [
          { key: "x", rounds: { "1": { map: "one" }, "2": { map: "one" }, "3": { map: "one" } } },
          { key: "y", rounds: { "1": { map: "one" }, "2": { map: "one" }, "3": { map: "one" } } },
        ],
      },
    ],
  },
  flow: [{ key: "lobby", step: "lobby" }, rounds, { key: "done", step: "end", blocks: [] }],
};

test("a rounds stage becomes the practice, then each round with what goes before and after it", () => {
  const parsed = definitionSchema.parse(study);
  expect(parsed.flow.map((stage) => stage.key)).toEqual([
    "lobby",
    "round-0",
    "round-1",
    "change-1",
    "score-1",
    "switch",
    "round-2",
    "change-2",
    "score-2",
    "round-3",
    "change-3",
    "score-3",
    "done",
  ]);
  expect(parsed.flow[1]).toEqual({
    key: "round-0",
    step: "activity",
    channel: "main",
    seconds: 60,
    start: "together",
    round: { number: 0, practice: true, of: 3 },
    task: "map",
    map: "practice",
    finish: "follower",
  });
  expect(parsed.flow[2]).toEqual({
    key: "round-1",
    step: "activity",
    channel: "main",
    seconds: 60,
    start: "together",
    round: { number: 1, practice: false, of: 3 },
    task: "map",
    finish: "follower",
  });
  expect(parsed.flow[4]).toEqual({ key: "score-1", step: "score", round: 1 });
});

test("with no practice, the rounds start at 1", () => {
  const { practice: _, ...noPractice } = rounds;
  const parsed = definitionSchema.parse({
    ...study,
    flow: [{ key: "lobby", step: "lobby" }, noPractice, { key: "done", step: "end", blocks: [] }],
  });
  expect(parsed.flow.map((stage) => stage.key).slice(0, 3)).toEqual([
    "lobby",
    "round-1",
    "change-1",
  ]);
});

test("expanding a flow with no rounds stage changes nothing", () => {
  const flow = definitionSchema.parse(study).flow;
  expect(expandRounds(flow)).toEqual(flow);
});

test("parsing an expanded study again gives the same study", () => {
  const parsed = definitionSchema.parse(study);
  expect(definitionSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
});

test("roles swap every round, the first seat holding the first role in the practice", () => {
  const parsed = definitionSchema.parse(study);
  const rolesOf = (seat: string, first: string) =>
    [0, 1, 2, 3].map((round) => roleOf(parsed, seat, first, round));
  expect(rolesOf("a", "a")).toEqual(["giver", "follower", "giver", "follower"]);
  expect(rolesOf("b", "a")).toEqual(["follower", "giver", "follower", "giver"]);
  expect(rolesOf("b", "b")).toEqual(["giver", "follower", "giver", "follower"]);
});

test("a study with no roles gives nobody a role", () => {
  const { name, title, seats, channels } = study;
  const parsed = definitionSchema.parse({ name, title, seats, channels });
  expect(roleOf(parsed, "a", "a", 0)).toBeNull();
});
