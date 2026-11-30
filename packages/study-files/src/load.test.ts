import path from "node:path";
import { cells } from "@eutropia/core";
import { expect, test } from "vitest";
import { loadStudy, parseStudy } from "./load.ts";

const examples = path.resolve(import.meta.dirname, "../../../studies/examples");

test("the pair chat loads as one open chat, with order kept by default", async () => {
  const result = await loadStudy(path.join(examples, "pair-chat"));
  expect(result).toEqual({
    ok: true,
    study: {
      name: "pair-chat",
      title: "Two people in a chat",
      platform: { template: "plain", accent: "#1F5FBF", features: {} },
      seats: [
        { key: "a", name: null, features: {} },
        { key: "b", name: null, features: {} },
      ],
      channels: [{ key: "main", label: null }],
      delay: { kind: "by-length", baseMs: 3000, perCharMs: 30, capMs: 6000 },
      keepOrder: true,
      flow: [
        { key: "lobby", step: "lobby", waitSeconds: 300, blocks: [] },
        { key: "chat", step: "activity", channel: "main", seconds: null, start: "first" },
      ],
      dropout: { graceSeconds: 60, others: "end" },
      models: {},
      mediators: [],
      agents: {},
      tellings: { partnerIsAgent: "shown" },
    },
  });
});

test("the day out loads with its pages and questions inside", async () => {
  const result = await loadStudy(path.join(examples, "day-out"));
  if (!result.ok) throw new Error(result.problems.join("\n"));
  const { flow } = result.study;
  expect(flow.map((stage) => `${stage.key}:${stage.step}`)).toEqual([
    "welcome:page",
    "before:questions",
    "lobby:lobby",
    "chat:activity",
    "after:questions",
    "survey:link",
    "done:end",
  ]);
  const welcome = flow[0];
  if (welcome?.step !== "page") throw new Error("expected a page");
  expect(welcome.button).toBe("Start");
  expect(welcome.blocks[0]).toEqual({
    kind: "heading",
    level: 1,
    spans: [{ text: "Plan a day out" }],
  });
  const lobby = flow[2];
  if (lobby?.step !== "lobby") throw new Error("expected a lobby");
  expect(lobby.waitSeconds).toBe(300);
  expect(lobby.blocks[0]).toMatchObject({ kind: "paragraph" });
  expect(Object.keys(result.study.endings ?? {}).toSorted()).toEqual([
    "declined",
    "dropped",
    "left",
    "no-partner",
    "partner-left",
  ]);
  const after = flow[4];
  if (after?.step !== "questions") throw new Error("expected questions");
  expect(after.title).toBe("About the conversation");
  expect(after.questions.map((question) => question.key)).toEqual(["enjoy", "agreed", "more"]);
  // Nothing of the files' own layout is left in what gets frozen.
  expect(JSON.stringify(result.study)).not.toContain("pages/");
});

test("a broken study gets one plain problem per mistake, naming the field", async () => {
  const result = await loadStudy(path.join(examples, "broken"));
  if (result.ok) throw new Error("expected problems");
  expect(result.problems).toHaveLength(3);
  for (const field of ["seats", "delay", "name"]) {
    expect(result.problems.filter((problem) => problem.includes(field))).toHaveLength(1);
  }
});

test("a broken flow gets one plain sentence per mistake", async () => {
  const result = await loadStudy(path.join(examples, "broken-flow"));
  if (result.ok) throw new Error("expected problems");
  const expected = [
    "pages/nowhere.md",
    "pages/table.md has a table",
    'the key "welcome" is used twice',
    'there\'s no channel called "side"',
    'the key "enjoy" is used twice',
    "{seat}",
    "an end stage has to be the last one",
    "the last stage has to be an end or an activity",
    "reactions",
    "outside the study's folder",
  ];
  for (const part of expected) {
    expect(
      result.problems.filter((problem) => problem.includes(part)),
      part,
    ).toHaveLength(1);
  }
  expect(result.problems).toHaveLength(expected.length);
  for (const problem of result.problems) expect(problem).toMatch(/\.$/);
});

test("a broken design gets one plain sentence per mistake", async () => {
  const result = await loadStudy(path.join(examples, "broken-design"));
  if (result.ok) throw new Error("expected problems");
  const expected = [
    'design.factors.0.levels: the key "shown" is used twice',
    "reactions",
    'there\'s no seat called "c"',
    "design.factors.2.levels: needs at least two levels",
    "a block of 6 can't hold 4 cells evenly",
  ];
  for (const part of expected) {
    expect(
      result.problems.filter((problem) => problem.includes(part)),
      part,
    ).toHaveLength(1);
  }
  expect(result.problems).toHaveLength(expected.length);
  for (const problem of result.problems) expect(problem).toMatch(/\.$/);
});

test("the day-out example has four cells, filled in blocks of four", async () => {
  const result = await loadStudy(path.join(examples, "day-out"));
  if (!result.ok) throw new Error(result.problems.join(" "));
  expect(cells(result.study).map((cell) => cell.key)).toEqual([
    "shown.both",
    "shown.one",
    "hidden.both",
    "hidden.one",
  ]);
  expect(result.study.design?.fill).toEqual({ kind: "blocks", size: 4 });
});

test("a folder with no study.yaml says so", async () => {
  const result = await loadStudy(path.join(examples, "nowhere"));
  if (result.ok) throw new Error("expected problems");
  expect(result.problems).toHaveLength(1);
  expect(result.problems[0]).toContain("study.yaml");
});

test("two seats with the same key are a problem", () => {
  const result = parseStudy({
    name: "twins",
    title: "Twins",
    seats: [{ key: "a" }, { key: "a" }],
    channels: [{ key: "main" }],
  });
  if (result.ok) throw new Error("expected problems");
  expect(result.problems.join(" ")).toContain("seats: has a key used twice");
});

test("the day out has a way to decline, and a page for people who do", async () => {
  const result = await loadStudy(path.join(examples, "day-out"));
  if (!result.ok) throw new Error(result.problems.join("\n"));
  expect(result.study.flow[0]).toMatchObject({ decline: "I don't want to take part" });
  expect(result.study.endings?.declined?.blocks[0]).toMatchObject({ kind: "heading" });
});

test("broken recruiting gets one plain sentence per mistake", async () => {
  const result = await loadStudy(path.join(examples, "broken-recruit"));
  expect(result).toEqual({
    ok: false,
    problems: [
      "There's no file pages/declined.md in the study's folder.",
      "recruit: the flow needs an end stage, which is where a completion code is given.",
      "endings.declined: no page has a decline button, so nobody can end this way.",
    ],
  });
});

test("a broken lobby gets one plain sentence per mistake", async () => {
  const result = await loadStudy(path.join(examples, "broken-lobby"));
  expect(result).toEqual({
    ok: false,
    problems: [
      "There's no file pages/lobby.md in the study's folder.",
      "flow: can have only one lobby.",
      "flow.0: an activity has to come after the lobby, since it needs a partner.",
      "flow.3: a lobby can't be the last stage: there has to be something to be matched for.",
    ],
  });
});

test("smart replies loads with its models, its list, its persona and its design", async () => {
  const result = await loadStudy(path.join(examples, "smart-replies"));
  if (!result.ok) throw new Error(result.problems.join("\n"));
  const { study } = result;
  expect(Object.keys(study.models).toSorted()).toEqual(["partner", "suggest"]);
  expect(study.spending).toEqual({ limitUsd: 5 });
  const [mediator] = study.mediators;
  expect(mediator).toMatchObject({ kind: "suggested-replies", model: "suggest", count: 3 });
  expect(mediator?.list.length).toBeGreaterThanOrEqual(3);
  expect(study.agents.partner?.persona).toContain("rainy day");
  expect(study.agents.partner?.persona).not.toContain("personas/");
  expect(cells(study).map((cell) => cell.key)).toEqual(["one", "both"]);
  expect(study.flow.find((stage) => stage.step === "lobby")).toMatchObject({
    fallback: "agent",
    agent: "partner",
  });
});

test("a broken models file gets one plain sentence per mistake", async () => {
  const result = await loadStudy(path.join(examples, "broken-models"));
  expect(result).toEqual({
    ok: false,
    problems: [
      "There's no file lists/missing.yaml in the study's folder.",
      "There's no file personas/partner.md in the study's folder.",
      "spending.limitUsd: a study that calls a model needs a spending limit.",
      'agents.partner.model: there\'s no model called "big".',
    ],
  });
});
