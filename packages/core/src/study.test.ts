import { describe, expect, test } from "vitest";
import {
  bonusSources,
  DEFAULT_CHAT_ENDED_NOTICE,
  DEFAULT_PARTNER_LEFT_NOTICE,
  DEFAULT_REPORT_CONFIRM,
  definitionSchema,
  endingsOf,
  lobbyOf,
  resolvedText,
  soloStages,
  warningsOf,
} from "./study.ts";
import { textsFor } from "./texts.ts";

const base = {
  name: "day-out",
  title: "Plan a day out",
  seats: [{ key: "a" }, { key: "b", name: "Alex", features: { timer: false } }],
  channels: [{ key: "main" }],
};

function problems(raw: unknown): string {
  const result = definitionSchema.safeParse(raw);
  if (result.success) throw new Error("expected problems");
  return result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n");
}

test("a study with no flow is one open chat on its first channel", () => {
  const study = definitionSchema.parse(base);
  // Every study has a lobby. One that doesn't say where is matched at the door.
  expect(study.flow).toEqual([
    { key: "lobby", step: "lobby", waitSeconds: 300, blocks: [] },
    { key: "chat", step: "activity", channel: "main", seconds: null, start: "first" },
  ]);
  expect(study.dropout).toEqual({ graceSeconds: 60, others: "end" });
  expect(study.platform).toEqual({ template: "plain", accent: "#1F5FBF", features: {} });
  expect(study.seats).toEqual([
    { key: "a", name: null, features: {} },
    { key: "b", name: "Alex", features: { timer: false } },
  ]);
  expect(study.channels).toEqual([{ key: "main", label: null, states: {} }]);
  expect(study.delay).toEqual({ kind: "none" });
  expect(study.keepOrder).toBe(true);
});

test("stages get their defaults", () => {
  const study = definitionSchema.parse({
    ...base,
    flow: [
      { key: "welcome", step: "page", blocks: [] },
      {
        key: "before",
        step: "questions",
        title: "Before",
        questions: [{ key: "more", kind: "text", text: "Anything?" }],
      },
      { key: "chat", step: "activity", channel: "main", seconds: 300, start: "together" },
      {
        key: "survey",
        step: "link",
        blocks: [],
        url: "https://example.org/s?seat={seat}",
      },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  expect(study.flow.map((stage) => stage.key)).toEqual([
    "lobby",
    "welcome",
    "before",
    "chat",
    "survey",
    "done",
  ]);
  expect(study.flow[1]).toMatchObject({ button: "Continue" });
  expect(study.flow[2]).toMatchObject({ questions: [{ key: "more", optional: false }] });
  expect(study.flow[4]).toMatchObject({ button: "Continue" });
});

test("a scale needs a lowest point under its highest, and at most eleven points", () => {
  const scale = (min: number, max: number) => ({
    ...base,
    flow: [
      {
        key: "q",
        step: "questions",
        title: "Q",
        questions: [{ key: "s", kind: "scale", text: "How much?", min, max }],
      },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  expect(definitionSchema.safeParse(scale(1, 7)).success).toBe(true);
  expect(definitionSchema.safeParse(scale(0, 10)).success).toBe(true);
  expect(problems(scale(5, 5))).toContain("lowest");
  expect(problems(scale(0, 11))).toContain("eleven");
});

test("a choice needs two options with different keys", () => {
  const choice = (options: { key: string; text: string }[]) => ({
    ...base,
    flow: [
      {
        key: "q",
        step: "questions",
        title: "Q",
        questions: [{ key: "c", kind: "choice", text: "Which?", options }],
      },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  expect(problems(choice([{ key: "yes", text: "Yes" }]))).toContain("two");
  expect(
    problems(
      choice([
        { key: "yes", text: "Yes" },
        { key: "yes", text: "Yes again" },
      ]),
    ),
  ).toContain("used twice");
});

test("the flow's own mistakes are each named", () => {
  const text = problems({
    ...base,
    platform: { features: { polls: true } },
    flow: [
      { key: "one", step: "page", blocks: [] },
      { key: "one", step: "activity", channel: "side" },
      { key: "survey", step: "link", blocks: [], url: "https://example.org/s" },
      { key: "done", step: "end", blocks: [] },
      { key: "after", step: "page", blocks: [] },
    ],
  });
  expect(text).toContain('the key "one" is used twice');
  expect(text).toContain('there\'s no channel called "side"');
  expect(text).toContain("{seat}");
  expect(text).toContain("an end stage has to be the last one");
  expect(text).toContain("the last stage has to be an end or an activity");
  expect(text).toContain("polls");
});

test("an accent has to be a hex colour, and a link has to be a web address", () => {
  expect(problems({ ...base, platform: { accent: "blue" } })).toContain("accent");
  expect(
    problems({
      ...base,
      flow: [
        { key: "s", step: "link", blocks: [], url: "javascript:alert({seat})" },
        { key: "done", step: "end", blocks: [] },
      ],
    }),
  ).toContain("http");
});

test("a study that says nothing of its platform is Plain, with no theme, exactly as before", () => {
  expect(definitionSchema.parse(base).platform).toEqual({
    template: "plain",
    accent: "#1F5FBF",
    features: {},
  });
});

test("a study can be Messenger, in light, dark, or the device's setting", () => {
  for (const theme of ["light", "dark", "device"]) {
    const study = definitionSchema.parse({ ...base, platform: { template: "messenger", theme } });
    expect(study.platform).toMatchObject({ template: "messenger", theme });
  }
  expect(problems({ ...base, platform: { template: "slack" } })).toContain(
    "must be one of: plain, messenger",
  );
  expect(problems({ ...base, platform: { theme: "sepia" } })).toContain(
    "must be one of: light, dark, device",
  );
});

test("the new features can be set like any other", () => {
  const study = definitionSchema.parse({
    ...base,
    platform: { features: { readMarks: false, reactions: false, replies: false, forward: false } },
  });
  expect(study.platform.features).toEqual({
    readMarks: false,
    reactions: false,
    replies: false,
    forward: false,
  });
});

test("a timed activity needs a stage after it", () => {
  const flow = [{ key: "chat", step: "activity", channel: "main", seconds: 60 }];
  expect(problems({ ...base, flow })).toContain("can't be the last stage");
  expect(
    definitionSchema.safeParse({
      ...base,
      flow: [...flow, { key: "done", step: "end", blocks: [] }],
    }).success,
  ).toBe(true);
});

test("a chat with no time limit can only be the last stage, since nothing else ends it", () => {
  const flow = [
    { key: "chat", step: "activity", channel: "main" },
    { key: "done", step: "end", blocks: [] },
  ];
  expect(problems({ ...base, flow })).toContain("needs a time limit");
});

test("several activities are allowed only when they share one channel", () => {
  const flow = (second: string) => [
    { key: "one", step: "activity", channel: "main", seconds: 60 },
    { key: "two", step: "activity", channel: second, seconds: 60 },
    { key: "done", step: "end", blocks: [] },
  ];
  const twoChannels = { ...base, channels: [{ key: "main" }, { key: "side" }] };
  expect(definitionSchema.safeParse({ ...twoChannels, flow: flow("main") }).success).toBe(true);
  expect(problems({ ...twoChannels, flow: flow("side") })).toContain(
    "flow: activities have to share one channel for now",
  );
});

test("a seat's fixed name is its key, and the old word is refused by name", () => {
  expect(problems({ ...base, seats: [{ role: "a" }, { key: "b" }] })).toContain(
    "seats.0.role: `role` is now `key`",
  );
});

const twoLevels = [{ key: "on" }, { key: "off" }];
const withDesign = (design: unknown) => ({ ...base, design });

test("a level can change features for everyone, or for one seat", () => {
  const study = definitionSchema.parse(
    withDesign({
      factors: [
        {
          key: "labels",
          levels: [
            { key: "shown" },
            {
              key: "hidden",
              features: { messageLabels: false },
              seats: { b: { features: { timer: true } } },
            },
          ],
        },
      ],
      fill: { kind: "blocks", size: 4 },
    }),
  );
  expect(study.design?.factors[0]?.levels).toEqual([
    { key: "shown", features: {}, seats: {}, rounds: {} },
    {
      key: "hidden",
      features: { messageLabels: false },
      seats: { b: { features: { timer: true } } },
      rounds: {},
    },
  ]);
  expect(study.design?.fill).toEqual({ kind: "blocks", size: 4 });
});

test("a level that names a seat the study doesn't have is a problem", () => {
  const found = problems(
    withDesign({
      factors: [
        { key: "f", levels: [{ key: "on", seats: { c: { features: {} } } }, { key: "off" }] },
      ],
    }),
  );
  expect(found).toBe('design.factors.0.levels.0.seats.c: there\'s no seat called "c"');
});

test("a level that names a feature that doesn't exist is a problem", () => {
  const found = problems(
    withDesign({
      factors: [{ key: "f", levels: [{ key: "on", features: { polls: true } }, { key: "off" }] }],
    }),
  );
  expect(found).toContain("design.factors.0.levels.0.features");
  expect(found).toContain("polls");
  expect(found.split("\n")).toHaveLength(1);
});

test("two levels of a factor, or two factors, can't share a key", () => {
  expect(
    problems(withDesign({ factors: [{ key: "f", levels: [{ key: "on" }, { key: "on" }] }] })),
  ).toBe('design.factors.0.levels: the key "on" is used twice');
  expect(
    problems(
      withDesign({
        factors: [
          { key: "f", levels: twoLevels },
          { key: "f", levels: twoLevels },
        ],
      }),
    ),
  ).toBe('design.factors: the key "f" is used twice');
});

test("a factor needs at least two levels, and a design at least one factor", () => {
  expect(problems(withDesign({ factors: [{ key: "f", levels: [{ key: "on" }] }] }))).toBe(
    "design.factors.0.levels: needs at least two levels",
  );
  expect(problems(withDesign({ factors: [] }))).toBe("design.factors: needs at least one factor");
});

test("a block has to hold every cell equally often", () => {
  const design = (size: unknown) => ({
    factors: [
      { key: "f", levels: twoLevels },
      { key: "g", levels: twoLevels },
    ],
    fill: { kind: "blocks", size },
  });
  expect(problems(withDesign(design(6)))).toBe(
    "design.fill.size: a block of 6 can't hold 4 cells evenly",
  );
  expect(problems(withDesign(design(0)))).toContain("design.fill.size");
  expect(definitionSchema.safeParse(withDesign(design(8))).success).toBe(true);
});

test("a design can have at most 64 cells", () => {
  const factor = (key: string) => ({ key, levels: [{ key: "x" }, { key: "y" }, { key: "z" }] });
  const four = ["f", "g", "h", "i"].map(factor);
  expect(problems(withDesign({ factors: four }))).toBe(
    "design: makes 81 cells, and the most a study can have is 64",
  );
  expect(definitionSchema.safeParse(withDesign({ factors: four.slice(0, 3) })).success).toBe(true);
});

test("a way of filling cells that doesn't exist is a problem", () => {
  expect(
    problems(withDesign({ factors: [{ key: "f", levels: twoLevels }], fill: { kind: "list" } })),
  ).toBe("design.fill.kind: must be one of: blocks, random");
});

const page = (more: object = {}) => ({ key: "consent", step: "page", blocks: [], ...more });
const end = { key: "done", step: "end", blocks: [] };

test("a study can say its people come from Prolific, with a code for each ending unless it says one", () => {
  const study = definitionSchema.parse({
    ...base,
    recruit: { from: "prolific" },
    flow: [page({ decline: "I don't agree" }), end],
    endings: { declined: { blocks: [] } },
  });
  expect(study.recruit).toEqual({ from: "prolific", codes: "each" });
  expect(study.flow[1]).toMatchObject({ decline: "I don't agree" });
  expect(endingsOf(study)).toEqual([
    "finished",
    "declined",
    "no-partner",
    "partner-left",
    "left",
    "dropped",
  ]);
  const one = definitionSchema.parse({
    ...base,
    recruit: { from: "prolific", codes: "one" },
    flow: [page(), end],
  });
  expect(one.recruit).toEqual({ from: "prolific", codes: "one" });
  expect(endingsOf(one)).not.toContain("declined");
});

test("a study with no end stage has no endings, and a decline button needs no recruit", () => {
  // Anyone can wait for nobody, lose a partner, leave, or drop out, whatever the flow.
  const always = ["no-partner", "partner-left", "left", "dropped"];
  expect(endingsOf(definitionSchema.parse(base))).toEqual(always);
  const study = definitionSchema.parse({ ...base, flow: [page({ decline: "No thanks" }), end] });
  expect(study.recruit).toBeUndefined();
  expect(endingsOf(study)).toEqual(["finished", "declined", ...always]);
});

test("a place to recruit from that isn't Prolific is refused by name", () => {
  expect(problems({ ...base, recruit: { from: "mturk" }, flow: [page(), end] })).toBe(
    "recruit.from: must be prolific or link",
  );
  expect(problems({ ...base, recruit: { from: "prolific", codes: "two" }, flow: [end] })).toBe(
    "recruit.codes: must be each or one",
  );
});

const panel = "https://panel.example/complete?uid={id}";

test("a study can recruit by link, with a return link for each ending that has one", () => {
  const study = definitionSchema.parse({
    ...base,
    recruit: { from: "link", links: { finished: panel, left: "https://panel.example/out" } },
    flow: [page(), end],
  });
  expect(study.recruit).toEqual({
    from: "link",
    links: { finished: panel, left: "https://panel.example/out" },
  });
});

test("a link study needs a return link for finishing", () => {
  expect(problems({ ...base, recruit: { from: "link", links: {} }, flow: [page(), end] })).toBe(
    "recruit.links.finished: is missing",
  );
});

test("a missing return link for finishing is named even when another link is wrong", () => {
  const links = { left: "http://panel.example/out" };
  expect(problems({ ...base, recruit: { from: "link", links }, flow: [page(), end] })).toBe(
    ["recruit.links.finished: is missing", "recruit.links.left: must be an https address"].join(
      "\n",
    ),
  );
});

test("a return link for an ending the study can't have is a problem", () => {
  const links = { finished: panel, declined: panel };
  expect(problems({ ...base, recruit: { from: "link", links }, flow: [page(), end] })).toBe(
    "recruit.links.declined: this study can't end this way",
  );
});

test("a return link is https, except to this computer", () => {
  const study = (finished: string) => ({
    ...base,
    recruit: { from: "link", links: { finished } },
    flow: [page(), end],
  });
  expect(problems(study("http://panel.example/x"))).toBe(
    "recruit.links.finished: must be an https address",
  );
  expect(problems(study("not a link"))).toBe("recruit.links.finished: must be an https address");
  definitionSchema.parse(study("http://localhost:9/x?u={id}"));
  definitionSchema.parse(study("http://127.0.0.1:9/x"));
});

test("{id} is the only placeholder in a return link", () => {
  const links = { finished: "https://p.example/?a={uid}" };
  expect(problems({ ...base, recruit: { from: "link", links }, flow: [page(), end] })).toBe(
    "recruit.links.finished: the only placeholder is {id}",
  );
});

test("a link study can pass the id on to a survey", () => {
  const link = {
    key: "survey",
    step: "link",
    blocks: [],
    url: "https://s.example/?s={seat}&id={externalId}",
  };
  definitionSchema.parse({
    ...base,
    recruit: { from: "link", links: { finished: panel } },
    flow: [link, end],
  });
});

test("a page for an ending nobody can reach is a problem", () => {
  expect(problems({ ...base, flow: [page(), end], endings: { declined: { blocks: [] } } })).toBe(
    "endings.declined: no page has a decline button, so nobody can end this way",
  );
});

test("a link can pass on the recruitment id only when the study recruits", () => {
  const link = {
    key: "survey",
    step: "link",
    blocks: [],
    url: "https://example.org/s?seat={seat}&id={externalId}",
  };
  expect(problems({ ...base, flow: [link, end] })).toBe(
    "flow.0.url: {externalId} needs a recruit section, which says where the id comes from",
  );
  definitionSchema.parse({ ...base, recruit: { from: "prolific" }, flow: [link, end] });
});

test("a study that recruits needs an end stage, where the code is given", () => {
  expect(problems({ ...base, recruit: { from: "prolific" } })).toBe(
    "recruit: the flow needs an end stage, which is where a completion code is given",
  );
});

test("a link study needs an end stage, where people are sent back to the panel", () => {
  expect(problems({ ...base, recruit: { from: "link", links: { finished: panel } } })).toBe(
    "recruit: the flow needs an end stage, which is where people are sent back to the panel",
  );
});

const chat = { key: "chat", step: "activity", channel: "main", seconds: 60, start: "together" };
const lobby = (more: object = {}) => ({ key: "lobby", step: "lobby", ...more });

test("a lobby is a stage: what's before it is done alone, and what's after it in a seat", () => {
  const study = definitionSchema.parse({
    ...base,
    flow: [page(), lobby({ waitSeconds: 120, blocks: [] }), chat, end],
    dropout: { graceSeconds: 30, others: "continue" },
    endings: { "no-partner": { blocks: [] }, dropped: { blocks: [] } },
  });
  expect(lobbyOf(study)).toMatchObject({ index: 1, stage: { waitSeconds: 120 } });
  expect(soloStages(study).map((stage) => stage.key)).toEqual(["consent"]);
  expect(study.dropout).toEqual({ graceSeconds: 30, others: "continue" });
  expect(study.flow).toHaveLength(4);

  const atTheDoor = definitionSchema.parse({ ...base, flow: [page(), chat, end] });
  expect(lobbyOf(atTheDoor).index).toBe(0);
  expect(soloStages(atTheDoor)).toEqual([]);
});

test("a lobby's mistakes are each named", () => {
  expect(problems({ ...base, flow: [lobby(), page(), lobby({ key: "again" }), chat, end] })).toBe(
    "flow: can have only one lobby",
  );
  expect(problems({ ...base, flow: [chat, lobby(), end] })).toBe(
    "flow.0: an activity has to come after the lobby, since it needs a partner",
  );
  const link = {
    key: "survey",
    step: "link",
    blocks: [],
    url: "https://example.org/s?seat={seat}",
  };
  expect(problems({ ...base, flow: [link, lobby(), chat, end] })).toBe(
    "flow.0: a link has to come after the lobby, since it carries the seat's id",
  );
  expect(problems({ ...base, flow: [page(), lobby()] })).toBe(
    "flow.1: a lobby can't be the last stage: there has to be something to be matched for",
  );
  expect(problems({ ...base, flow: [page({ key: "lobby" }), chat, end] })).toBe(
    'flow.0: the key "lobby" is kept for the lobby. Give this stage another key, or make it the lobby',
  );
});

test("how long to wait, and how long to wait for someone to come back, have limits", () => {
  expect(problems({ ...base, flow: [lobby({ waitSeconds: 5 }), chat, end] })).toBe(
    "flow.0.waitSeconds: must be at least 10",
  );
  expect(problems({ ...base, flow: [lobby({ waitSeconds: 4000 }), chat, end] })).toBe(
    "flow.0.waitSeconds: must be at most 3600",
  );
  expect(problems({ ...base, dropout: { graceSeconds: 2 } })).toBe(
    "dropout.graceSeconds: must be at least 5",
  );
  expect(problems({ ...base, dropout: { graceSeconds: 700 } })).toBe(
    "dropout.graceSeconds: must be at most 600",
  );
  expect(problems({ ...base, dropout: { others: "pause" } })).toBe(
    "dropout.others: must be end, continue or { goTo: a stage's key }",
  );
});

const models = {
  suggest: { provider: "anthropic", model: "claude-haiku-5-5", effort: "low" },
  partner: { provider: "anthropic", model: "claude-sonnet-5-5", effort: "low" },
};
const suggest = {
  kind: "suggested-replies",
  channel: "main",
  model: "suggest",
  list: ["Yes", "No"],
};
const withModels = {
  ...base,
  models,
  spending: { limitUsd: 5 },
  mediators: [suggest],
  agents: { partner: { model: "partner", persona: "You are planning a day out." } },
};

test("a study names its models, its suggestions, its agents and its spending limit", () => {
  const study = definitionSchema.parse({
    ...withModels,
    seats: [{ key: "a" }, { key: "b", agent: "partner" }],
    flow: [{ key: "lobby", step: "lobby", fallback: "agent", agent: "partner" }, chat, end],
  });
  expect(study.models.suggest).toEqual({
    provider: "anthropic",
    model: "claude-haiku-5-5",
    effort: "low",
    maxTokens: 1000,
  });
  expect(study.mediators[0]).toEqual({ ...suggest, count: 3, budgetMs: 3000 });
  expect(study.seats[1]).toMatchObject({ key: "b", agent: "partner" });
  expect(study.flow[0]).toMatchObject({ fallback: "agent", agent: "partner" });
  expect(study.tellings).toEqual({ partnerIsAgent: "shown" });
  // A study that calls no model needs none of this.
  expect(definitionSchema.parse(base)).toMatchObject({ models: {}, mediators: [], agents: {} });
});

test("names that point nowhere, and a model with no limit, are each refused", () => {
  const found = problems({
    ...base,
    models,
    mediators: [{ ...suggest, model: "nope", channel: "elsewhere" }],
    agents: { partner: { model: "missing", persona: "p" } },
    seats: [{ key: "a" }, { key: "b", agent: "ghost" }],
    flow: [{ key: "lobby", step: "lobby", fallback: "agent" }, chat, end],
  });
  expect(found.split("\n").toSorted()).toEqual(
    [
      "spending.limitUsd: a study that calls a model needs a spending limit",
      'mediators.0.model: there\'s no model called "nope"',
      'mediators.0.channel: there\'s no channel called "elsewhere"',
      'agents.partner.model: there\'s no model called "missing"',
      'seats.1.agent: there\'s no agent called "ghost"',
      "flow.0.agent: a lobby that falls back to an agent has to say which agent",
    ].toSorted(),
  );
});

test("suggestions need somewhere to come from, and sensible numbers", () => {
  expect(
    problems({ ...withModels, mediators: [{ kind: "suggested-replies", channel: "main" }] }),
  ).toBe("mediators.0: suggestions need a model, a list, or both");
  expect(problems({ ...withModels, mediators: [{ ...suggest, count: 9 }] })).toBe(
    "mediators.0.count: must be at most 5",
  );
  expect(problems({ ...withModels, mediators: [{ ...suggest, budgetMs: 100 }] })).toBe(
    "mediators.0.budgetMs: must be at least 500",
  );
});

test("a study needs at least one person, and an AI seat can't be given suggestions", () => {
  expect(
    problems({
      ...withModels,
      seats: [
        { key: "a", agent: "partner" },
        { key: "b", agent: "partner" },
      ],
    }),
  ).toBe("seats: at least one seat has to be for a person");
  expect(
    problems({
      ...withModels,
      seats: [{ key: "a" }, { key: "b", agent: "partner", features: { suggestions: true } }],
    }),
  ).toBe("seats.1: an AI seat can't be given suggestions");
});

test("an OpenAI-style model has to say where its server is, and thinking can only be turned off on Haiku", () => {
  expect(
    problems({ ...withModels, models: { ...models, local: { provider: "openai", model: "m" } } }),
  ).toBe("models.local.baseUrl: an OpenAI-style model needs the address of its server");
  expect(
    problems({
      ...withModels,
      models: { ...models, partner: { ...models.partner, thinking: false } },
    }),
  ).toBe("models.partner.thinking: only claude-haiku-5-5 can have its thinking turned off");
});

test("hiding that a partner is an AI is allowed, and warned about", () => {
  const study = definitionSchema.parse({ ...withModels, tellings: { partnerIsAgent: "hidden" } });
  expect(warningsOf(study)).toEqual([
    "tellings.partnerIsAgent is hidden: people won't be told their partner is an AI. That is deception, and needs your IRB's approval.",
  ]);
  expect(warningsOf(definitionSchema.parse(withModels))).toEqual([]);
});

test("the key told is kept for the page about an AI partner", () => {
  expect(problems({ ...base, flow: [{ key: "told", step: "page", blocks: [] }, end] })).toBe(
    'flow.0: the key "told" is kept for the page that says a partner is an AI',
  );
});

test("an Anthropic model the platform has no price for is refused, and an OpenAI-style one is warned about", () => {
  expect(
    problems({
      ...withModels,
      models: { ...models, odd: { provider: "anthropic", model: "claude-made-up" } },
    }),
  ).toBe(
    "models.odd.model: claude-made-up has no price here, so the spending limit couldn't count it. Use one of: claude-haiku-5-5, claude-sonnet-5-5, claude-sonnet-5, claude-opus-5-5",
  );
  const local = definitionSchema.parse({
    ...withModels,
    models: { ...models, local: { provider: "openai", model: "m", baseUrl: "http://localhost:1" } },
  });
  expect(warningsOf(local)).toEqual([
    "models.local is an OpenAI-style model. Its calls are recorded, but its cost isn't known, so the spending limit doesn't count it.",
  ]);
});

test("a lobby that falls back to an AI without a page of its own is warned about", () => {
  const lobby = {
    key: "lobby",
    step: "lobby",
    waitSeconds: 60,
    fallback: "agent",
    agent: "partner",
  };
  expect(warningsOf(definitionSchema.parse({ ...withModels, flow: [lobby, chat, end] }))).toEqual([
    "flow.0: this lobby hands people to an AI when nobody comes, and has no page. The app says nothing about what happens at the limit, so say it on the lobby's page.",
  ]);
  const withPage = { ...lobby, blocks: [{ kind: "paragraph", spans: [{ text: "Wait here." }] }] };
  expect(
    warningsOf(definitionSchema.parse({ ...withModels, flow: [withPage, chat, end] })),
  ).toEqual([]);
});

describe("rounds", () => {
  const view = { start: [0.1, 0.9], landmarks: [{ name: "Old Mill", at: [0.3, 0.7] }] };
  const set = { giver: { ...view, finish: [0.9, 0.1], route: [[0.1, 0.9]] }, follower: view };
  const levels = (round: string, map: string) => [
    { key: "x", rounds: { "1": { map: "one" }, "2": { map: "one" }, [round]: { map } } },
    { key: "y", rounds: { "1": { map: "one" }, "2": { map: "one" } } },
  ];
  const rounds = (changes: Record<string, unknown> = {}) => ({
    key: "round",
    step: "rounds",
    channel: "main",
    seconds: 60,
    task: "map",
    practice: { map: "one" },
    count: 2,
    finish: "follower",
    before: {},
    after: [{ key: "score", step: "score" }],
    ...changes,
  });
  const study = (changes: Record<string, unknown> = {}, stage = rounds()) => ({
    ...base,
    roles: ["giver", "follower"],
    tasks: { map: { kind: "map", sets: { one: set } } },
    design: { factors: [{ key: "cell", levels: levels("2", "one") }] },
    flow: [{ key: "lobby", step: "lobby" }, stage, { key: "done", step: "end", blocks: [] }],
    ...changes,
  });

  test("a whole rounds study is fine", () => {
    expect(definitionSchema.safeParse(study()).error).toBeUndefined();
  });

  test("finish has to name a role", () => {
    expect(problems(study({}, rounds({ finish: "drawer" })))).toBe(
      'flow.1.finish: there\'s no role called "drawer"',
    );
  });

  test("a map task needs a finish role, the one that draws", () => {
    expect(problems(study({}, rounds({ finish: undefined })))).toBe(
      "flow.1.finish: a map task needs `finish`: the role that draws and can finish the round",
    );
  });

  test("a level's round has to be one of the rounds", () => {
    const design = { factors: [{ key: "cell", levels: levels("3", "one") }] };
    expect(problems(study({ design }))).toBe(
      "design.factors.0.levels.0.rounds.3: there's no round 3: the rounds go from 0 to 2",
    );
  });

  test("every map has to be one of the task's sets", () => {
    const design = { factors: [{ key: "cell", levels: levels("2", "two") }] };
    expect(problems(study({ design }, rounds({ practice: { map: "nope" } })))).toBe(
      [
        'flow.1.practice.map: the task "map" has no set called "nope"',
        'design.factors.0.levels.0.rounds.2.map: the task "map" has no set called "two"',
      ].join("\n"),
    );
  });

  test("a rounds stage's task has to be one of the study's tasks", () => {
    expect(problems(study({}, rounds({ task: "maze" })))).toContain(
      'flow.1.task: there\'s no task called "maze"',
    );
  });

  test("every main round needs a map from the design", () => {
    expect(problems(study({ design: undefined }))).toBe(
      [
        "flow.1: round 1 has no map: give it one in every level of a factor",
        "flow.1: round 2 has no map: give it one in every level of a factor",
      ].join("\n"),
    );
  });

  test("before has to name rounds between 1 and the count", () => {
    const page = { key: "note", step: "page", blocks: [] };
    expect(problems(study({}, rounds({ before: { "0": [page], "3": [page] } })))).toBe(
      [
        "flow.1.before.0: there's no round 0: the rounds go from 1 to 2",
        "flow.1.before.3: there's no round 3: the rounds go from 1 to 2",
      ].join("\n"),
    );
  });

  test("a study with rounds can't have an AI seat or a lobby that falls back to one", () => {
    const withAgents = study({
      seats: [{ key: "a" }, { key: "b", agent: "partner" }],
      models: { big: { provider: "anthropic", model: "claude-sonnet-5-5" } },
      agents: { partner: { model: "big", persona: "A person." } },
      spending: { limitUsd: 5 },
      flow: [
        { key: "lobby", step: "lobby", fallback: "agent", agent: "partner" },
        rounds(),
        { key: "done", step: "end", blocks: [] },
      ],
    });
    expect(problems(withAgents)).toBe(
      [
        "seats.1.agent: a study with rounds can't have an AI seat yet",
        "flow.0.fallback: a study with rounds can't fall back to an AI yet",
      ].join("\n"),
    );
  });

  test("roles need one key for each seat", () => {
    expect(problems(study({ roles: ["giver", "follower", "watcher"] }))).toContain(
      "roles: needs one key for each seat (2)",
    );
  });

  test("a map set's giver view needs a finish and a route, which the drawing is scored against", () => {
    const { route: _, ...noRoute } = set.giver;
    const tasks = { map: { kind: "map", sets: { one: { ...set, giver: noRoute } } } };
    expect(problems(study({ tasks }))).toBe(
      "tasks.map.sets.one.giver.route: is missing: the follower's drawing is scored against it",
    );
    const { finish: __, ...noFinish } = set.giver;
    const without = { map: { kind: "map", sets: { one: { ...set, giver: noFinish } } } };
    expect(problems(study({ tasks: without }))).toBe(
      "tasks.map.sets.one.giver.finish: is missing: the follower's drawing is scored against it",
    );
  });

  test("a study with a map task has to name its roles giver and follower", () => {
    // A map set's views are named for those roles, so another role would be given no map.
    const message =
      'roles: a study with a map task needs the roles "giver" and "follower", which its maps are drawn for';
    expect(problems(study({ roles: ["leader", "follower"] }))).toContain(message);
    expect(problems(study({ roles: [] }))).toContain(message);
    // The other way round is fine: it only says who gives first.
    expect(
      definitionSchema.safeParse(study({ roles: ["follower", "giver"] })).error,
    ).toBeUndefined();
  });

  test("a role can't be named twice, and there can be only one rounds stage", () => {
    expect(problems(study({ roles: ["giver", "giver"] }))).toContain(
      'roles: the key "giver" is used twice',
    );
    const after = [{ key: "note", step: "page", blocks: [] }];
    const flow = [
      { key: "lobby", step: "lobby" },
      rounds(),
      rounds({ key: "more", after }),
      { key: "done", step: "end", blocks: [] },
    ];
    expect(problems(study({ flow }))).toBe("flow: can have only one rounds stage");
  });

  test("a score stage goes only in a rounds stage's after", () => {
    const score = { key: "score", step: "score" };
    expect(problems(study({}, rounds({ before: { "1": [score] } })))).toBe(
      "flow.1.before.1.0: a score stage goes in a rounds stage's `after`",
    );
    expect(
      problems({ ...base, flow: [score, { key: "done", step: "end", blocks: [] }] }),
    ).toContain("flow.0: a score stage goes in a rounds stage's `after`");
  });
});

describe("channel states, tellings and checks", () => {
  const view = { start: [0.1, 0.9], landmarks: [{ name: "Old Mill", at: [0.3, 0.7] }] };
  const set = { giver: { ...view, finish: [0.9, 0.1], route: [[0.1, 0.9]] }, follower: view };
  const told = [{ kind: "paragraph", spans: [{ text: "Told." }] }];
  const state = (label: string, more: object = {}) => ({
    label,
    telling: told,
    announcement: told,
    ...more,
  });
  const states = (more: object = {}) => ({ plain: state("Plain"), shown: state("Shown"), ...more });
  const level = (key: string, first: string, second: string) => ({
    key,
    rounds: {
      "0": { state: first },
      "1": { map: "one", state: first },
      "2": { map: "one", state: second },
    },
  });
  const levels = [level("x", "plain", "shown"), level("y", "shown", "plain")];
  const rounds = (changes: Record<string, unknown> = {}) => ({
    key: "round",
    step: "rounds",
    channel: "main",
    seconds: 60,
    task: "map",
    practice: { map: "one" },
    count: 2,
    finish: "follower",
    ...changes,
  });
  const telling = (more: object = {}) => ({
    key: "channel-1",
    step: "telling",
    channel: "main",
    ...more,
  });
  const check = (more: object = {}) => ({
    key: "check-1",
    step: "check",
    channel: "main",
    text: "Can the rewriter change messages?",
    options: [
      { key: "yes", text: "Yes" },
      { key: "no", text: "No" },
    ],
    answers: { plain: "no", shown: "yes" },
    ...more,
  });
  const lobbyStage = { key: "lobby", step: "lobby" };
  const debrief = { key: "debrief", step: "page", blocks: [] };
  const endStage = { key: "done", step: "end", blocks: [] };
  const flowWith = (...middle: unknown[]) => [lobbyStage, ...middle, rounds(), debrief, endStage];
  const study = (changes: Record<string, unknown> = {}) => ({
    ...base,
    roles: ["giver", "follower"],
    tasks: { map: { kind: "map", sets: { one: set } } },
    channels: [{ key: "main", states: states() }],
    design: { factors: [{ key: "cell", levels }] },
    flow: flowWith(telling(), check()),
    ...changes,
  });

  test("a study with states, a telling and a check parses, with their defaults", () => {
    const parsed = definitionSchema.parse(study());
    expect(parsed.channels[0]?.states.plain).toEqual({
      label: "Plain",
      telling: told,
      announcement: told,
      claims: [],
      mediators: [],
    });
    expect(parsed.flow[1]).toEqual({
      key: "channel-1",
      step: "telling",
      channel: "main",
      announce: false,
      button: "Continue",
    });
    expect(parsed.flow[2]).toMatchObject({ key: "check-1", step: "check", tries: 2 });
    expect(parsed.design?.factors[0]?.levels[0]?.rounds["0"]).toEqual({
      state: "plain",
      features: {},
      seats: {},
    });
  });

  test("a channel that never had states gets none, and keeps its label", () => {
    const parsed = definitionSchema.parse({ ...base, channels: [{ key: "main", label: "Hi" }] });
    expect(parsed.channels).toEqual([{ key: "main", label: "Hi", states: {} }]);
  });

  test("a step that doesn't exist names telling and check among the ones that do", () => {
    expect(problems({ ...base, flow: [{ key: "x", step: "nope" }] })).toBe(
      "flow.0.step: must be one of: page, questions, lobby, activity, link, end, score, telling, check, held, withdraw, rounds",
    );
  });

  test("a channel with states has a label on each state, not one of its own", () => {
    const channels = [{ key: "main", label: "Chat", states: states() }];
    expect(problems(study({ channels }))).toBe(
      "channels.0.label: a channel with states gets its labels from them, so it can't have one of its own",
    );
  });

  test("a state's mediators are keyed mediators on its channel", () => {
    const channels = [
      {
        key: "main",
        states: states({ shown: state("Shown", { mediators: ["suggest", "nope"] }) }),
      },
      { key: "side" },
    ];
    const mediators = [
      { kind: "suggested-replies", channel: "main", list: ["Ok"] },
      { kind: "suggested-replies", key: "suggest", channel: "side", list: ["Ok"] },
    ];
    expect(problems(study({ channels, mediators }))).toBe(
      [
        'channels.0.states.shown.mediators.0: there\'s no mediator called "suggest" on the channel "main"',
        'channels.0.states.shown.mediators.1: there\'s no mediator called "nope" on the channel "main"',
        "mediators.0.key: a mediator on a channel with states needs a key, which the states name it by",
      ].join("\n"),
    );
    const keyed = [{ kind: "suggested-replies", key: "suggest", channel: "main", list: ["Ok"] }];
    const running = [
      { key: "main", states: states({ shown: state("Shown", { mediators: ["suggest"] }) }) },
    ];
    expect(
      definitionSchema.safeParse(study({ channels: running, mediators: keyed })).error,
    ).toBeUndefined();
  });

  test("every round on a channel with states gets a state in every cell, the practice too", () => {
    const partly = [
      level("x", "plain", "shown"),
      { key: "y", rounds: { "1": { map: "one", state: "shown" }, "2": { map: "one" } } },
    ];
    expect(problems(study({ design: { factors: [{ key: "cell", levels: partly }] } }))).toBe(
      [
        "flow.3: round 0 has no state: give it one in every level of a factor",
        "flow.3: round 2 has no state: give it one in every level of a factor",
      ].join("\n"),
    );
  });

  test("a channel with states can only be used in rounds", () => {
    const chatStage = { key: "chat", step: "activity", channel: "main", seconds: 60 };
    expect(problems(study({ flow: [lobbyStage, chatStage, ...flowWith().slice(1)] }))).toBe(
      "flow.1: a channel with states can only be used in rounds",
    );
  });

  test("a level's rounds go from 0 to the count, and 0 only with a practice", () => {
    const withRound = (round: string) => [
      {
        ...level("x", "plain", "shown"),
        rounds: { ...level("x", "plain", "shown").rounds, [round]: { state: "plain" } },
      },
      level("y", "shown", "plain"),
    ];
    expect(
      problems(study({ design: { factors: [{ key: "cell", levels: withRound("3") }] } })),
    ).toBe("design.factors.0.levels.0.rounds.3: there's no round 3: the rounds go from 0 to 2");
    const noPractice = study({
      flow: [lobbyStage, telling(), check(), rounds({ practice: undefined }), debrief, endStage],
    });
    expect(problems(noPractice)).toBe(
      [
        "design.factors.0.levels.0.rounds.0: there's no round 0: the rounds go from 1 to 2",
        "design.factors.0.levels.1.rounds.0: there's no round 0: the rounds go from 1 to 2",
      ].join("\n"),
    );
  });

  test("a state a level names has to be one of the round's channel's states", () => {
    const wrong = [level("x", "plain", "loud"), level("y", "shown", "plain")];
    expect(problems(study({ design: { factors: [{ key: "cell", levels: wrong }] } }))).toBe(
      'design.factors.0.levels.0.rounds.2.state: the channel "main" has no state called "loud"',
    );
  });

  test("a level's round can set features for everyone and for a seat it has", () => {
    const featured = [
      {
        ...level("x", "plain", "shown"),
        rounds: {
          ...level("x", "plain", "shown").rounds,
          "1": {
            map: "one",
            state: "plain",
            features: { timer: false },
            seats: { b: { features: { typingIndicator: false } }, c: { features: {} } },
          },
        },
      },
      level("y", "shown", "plain"),
    ];
    expect(problems(study({ design: { factors: [{ key: "cell", levels: featured }] } }))).toBe(
      'design.factors.0.levels.0.rounds.1.seats.c: there\'s no seat called "c"',
    );
  });

  test("a telling or a check names a channel with states", () => {
    const channels = [{ key: "main", states: states() }, { key: "side" }];
    expect(
      problems(
        study({
          channels,
          flow: flowWith(telling({ channel: "side" }), check({ channel: "nope" })),
        }),
      ),
    ).toBe(
      [
        'flow.1.channel: the channel "side" has no states to tell about',
        'flow.2.channel: there\'s no channel called "nope"',
      ].join("\n"),
    );
  });

  test("a telling or a check comes before an activity on its channel", () => {
    const flow = [lobbyStage, rounds(), telling(), check(), debrief, endStage];
    expect(problems(study({ flow }))).toBe(
      [
        'flow.2: there\'s no activity on the channel "main" after this stage',
        'flow.3: there\'s no activity on the channel "main" after this stage',
      ].join("\n"),
    );
  });

  test("a telling or a check comes after the lobby, since the state depends on the world's cell", () => {
    const flow = [telling(), check(), lobbyStage, rounds(), debrief, endStage];
    expect(problems(study({ flow }))).toBe(
      [
        "flow.0: a telling has to come after the lobby, since what it says depends on the world",
        "flow.1: a check has to come after the lobby, since its answer depends on the world",
      ].join("\n"),
    );
  });

  test("a telling and a check can sit before a round, but not after the last one", () => {
    const before = {
      "2": [telling({ key: "channel-2", announce: true }), check({ key: "check-2" })],
    };
    const parsed = definitionSchema.parse(
      study({ flow: flowWith(telling(), check()).with(3, rounds({ before })) }),
    );
    expect(parsed.flow.map((stage) => stage.key)).toEqual([
      "lobby",
      "channel-1",
      "check-1",
      "round-0",
      "round-1",
      "channel-2",
      "check-2",
      "round-2",
      "debrief",
      "done",
    ]);
    // In `after`, the copy that follows the last round has no round to be about.
    const after = flowWith(telling(), check()).with(
      3,
      rounds({ after: [check({ key: "again" })] }),
    );
    expect(problems(study({ flow: after }))).toBe(
      'flow.3.after.0: there\'s no activity on the channel "main" after this stage',
    );
  });

  test("announcing a state needs an announcement on every state of the channel", () => {
    const channels = [
      { key: "main", states: states({ plain: { label: "Plain", telling: told } }) },
    ];
    expect(
      problems(study({ channels, flow: flowWith(telling({ announce: true }), check()) })),
    ).toBe('flow.1.announce: the state "plain" has no announcement');
  });

  test("a check's answers are options of the check, for states its channel has", () => {
    const wrong = check({ answers: { shown: "maybe", loud: "yes" } });
    expect(problems(study({ flow: flowWith(telling(), wrong) }))).toBe(
      [
        'flow.2.answers.shown: "maybe" isn\'t one of the options',
        'flow.2.answers.loud: the channel "main" has no state called "loud"',
      ].join("\n"),
    );
  });

  test("a check may leave out some states, which it skips, but not all of them", () => {
    const partial = study({ flow: flowWith(telling(), check({ answers: { shown: "yes" } })) });
    expect(definitionSchema.safeParse(partial).success).toBe(true);
    expect(problems(study({ flow: flowWith(telling(), check({ answers: {} })) }))).toBe(
      "flow.2.answers: needs an answer for at least one state",
    );
  });

  test("a check needs two options with different keys, and from 1 to 5 tries", () => {
    const one = check({
      options: [{ key: "yes", text: "Yes" }],
      answers: { plain: "yes", shown: "yes" },
    });
    expect(problems(study({ flow: flowWith(telling(), one) }))).toBe(
      "flow.2.options: needs at least two",
    );
    const twice = check({
      options: [
        { key: "yes", text: "Yes" },
        { key: "yes", text: "Yes again" },
      ],
      answers: { plain: "yes", shown: "yes" },
    });
    expect(problems(study({ flow: flowWith(telling(), twice) }))).toBe(
      'flow.2.options: the key "yes" is used twice',
    );
    expect(problems(study({ flow: flowWith(telling(), check({ tries: 6 })) }))).toBe(
      "flow.2.tries: must be at most 5",
    );
  });

  test("a claim that doesn't run is deception, and needs a debrief page after the last round", () => {
    const channels = [
      { key: "main", states: states({ shown: state("Shown", { claims: ["rewriter"] }) }) },
    ];
    expect(problems(study({ channels }))).toBe(
      "tellings.debrief: people are told something runs that doesn't, so name the page stage after the last activity that explains it",
    );
    for (const named of ["done", "channel-1", "nowhere"]) {
      expect(problems(study({ channels, tellings: { debrief: named } }))).toBe(
        "tellings.debrief: has to name a page stage after the last activity",
      );
    }
    const parsed = definitionSchema.parse(study({ channels, tellings: { debrief: "debrief" } }));
    expect(parsed.tellings).toEqual({ partnerIsAgent: "shown", debrief: "debrief" });
    expect(warningsOf(parsed)).toEqual([
      'channels.main.states.shown tells people "rewriter" runs, and it doesn\'t',
    ]);
  });

  test("a score stage can't score a round the rounds don't have", () => {
    const flow = [
      lobbyStage,
      ...flowWith(telling(), check()).slice(1, -1),
      { key: "extra", step: "score", round: 3 },
      endStage,
    ];
    expect(problems(study({ flow }))).toBe(
      "flow.5.round: there's no round 3 to score: the rounds go from 1 to 2",
    );
  });

  describe("spell-check and filter mediators", () => {
    const spell = {
      kind: "spell-check",
      key: "spell",
      channel: "main",
      model: "spell",
      checks: ["same-words-same-order", { "max-edits": 2 }, { protect: "landmarks", distance: 2 }],
    };
    const screen = {
      kind: "filter",
      key: "screen",
      channel: "main",
      list: ["idiot", "shut up"],
      messages: "flag",
    };
    const running = (...keys: string[]) => [
      { key: "main", states: states({ shown: state("Shown", { mediators: keys }) }) },
    ];
    const mediated = (changes: Record<string, unknown> = {}) =>
      study({
        models: { spell: { provider: "anthropic", model: "claude-haiku-5-5", thinking: false } },
        spending: { limitUsd: 20 },
        delay: { kind: "fixed", ms: 3000 },
        mediators: [spell, screen],
        channels: running("spell", "screen"),
        ...changes,
      });

    test("a study names a spell-check and a filter, which its states run by key", () => {
      const parsed = definitionSchema.parse(mediated());
      expect(parsed.mediators).toEqual([spell, screen]);
      expect(parsed.channels[0]?.states.shown?.mediators).toEqual(["spell", "screen"]);
      expect(
        definitionSchema.parse(
          mediated({ mediators: [spell, { ...screen, messages: "withhold" }] }),
        ).mediators[1],
      ).toMatchObject({ messages: "withhold" });
    });

    test("a mediator's kind is one this platform has", () => {
      expect(problems(mediated({ mediators: [{ ...screen, kind: "rewriter" }] }))).toBe(
        "mediators.0.kind: must be one of: suggested-replies, spell-check, filter",
      );
    });

    test("a spell-check or a filter needs a key, used by no other mediator", () => {
      const { key: _spell, ...noKey } = spell;
      const { key: _screen, ...filterNoKey } = screen;
      expect(problems(mediated({ mediators: [noKey, filterNoKey] }))).toBe(
        ["mediators.0.key: its key is missing", "mediators.1.key: its key is missing"].join("\n"),
      );
      const suggest = { kind: "suggested-replies", key: "spell", channel: "main", list: ["Ok"] };
      expect(
        problems(
          mediated({
            mediators: [spell, { ...screen, key: "spell" }, suggest],
            channels: running("spell"),
          }),
        ),
      ).toBe('mediators: the key "spell" is used twice');
      // A suggestion list sharing a spell-check's key is refused too.
      expect(problems(mediated({ mediators: [spell, suggest], channels: running("spell") }))).toBe(
        'mediators: the key "spell" is used twice',
      );
    });

    test("two suggestion lists with one key still parse, as versions frozen before did", () => {
      const suggest = { kind: "suggested-replies", key: "suggest", channel: "main", list: ["Ok"] };
      expect(definitionSchema.safeParse({ ...base, mediators: [suggest, suggest] }).error).toBe(
        undefined,
      );
    });

    test("a spell-check's model is one of the study's, and the study has a spending limit", () => {
      expect(problems(mediated({ mediators: [{ ...spell, model: "nope" }, screen] }))).toBe(
        'mediators.0.model: there\'s no model called "nope"',
      );
      expect(problems(mediated({ spending: undefined }))).toBe(
        "spending.limitUsd: a study that calls a model needs a spending limit",
      );
    });

    test("a spell-check needs a delay of at least 1000 ms for every message", () => {
      const refused =
        "mediators.0: a spell-check needs a delay of at least 1000 ms, so it has time to run";
      expect(problems(mediated({ delay: { kind: "none" } }))).toBe(refused);
      expect(problems(mediated({ delay: { kind: "fixed", ms: 0 } }))).toBe(refused);
      expect(problems(mediated({ delay: { kind: "fixed", ms: 999 } }))).toBe(refused);
      const short = { kind: "by-length", baseMs: 500, perCharMs: 30, capMs: 6000 };
      expect(problems(mediated({ delay: short }))).toBe(refused);
      // The cap is the most any message waits, so one under 1000 is too short as well.
      const capped = { kind: "by-length", baseMs: 3000, perCharMs: 30, capMs: 500 };
      expect(problems(mediated({ delay: capped }))).toBe(refused);
      expect(
        definitionSchema.safeParse(mediated({ delay: { kind: "fixed", ms: 1000 } })).error,
      ).toBe(undefined);
      // map-task's rule.
      const mapTask = { kind: "by-length", baseMs: 3000, perCharMs: 30, capMs: 6000 };
      expect(definitionSchema.safeParse(mediated({ delay: mapTask })).error).toBe(undefined);
      // A filter alone needs none.
      expect(
        definitionSchema.safeParse(
          mediated({ delay: undefined, mediators: [screen], channels: running("screen") }),
        ).success,
      ).toBe(true);
    });

    test("protecting landmarks needs every activity on the channel to be a round of a map task", () => {
      // One open chat, with no task: there are no landmarks to protect.
      const chat = mediated({
        channels: [{ key: "main" }],
        design: undefined,
        roles: [],
        tasks: {},
        flow: [lobbyStage, { key: "chat", step: "activity", channel: "main" }],
      });
      expect(problems(chat)).toBe(
        'mediators.0.checks.2: protecting landmarks needs every activity on the channel "main" to be a round of a map task',
      );
      const unprotected = { ...spell, checks: ["same-words-same-order", { "max-edits": 2 }] };
      expect(
        definitionSchema.safeParse({ ...chat, mediators: [unprotected, screen] }).success,
      ).toBe(true);
    });

    test("max-edits and distance are whole numbers from 0 to 5", () => {
      const checks = (...given: unknown[]) =>
        mediated({ mediators: [{ ...spell, checks: given }, screen] });
      expect(problems(checks({ "max-edits": 6 }))).toBe(
        "mediators.0.checks.0.max-edits: must be at most 5",
      );
      expect(problems(checks({ "max-edits": 1.5 }))).toBe(
        "mediators.0.checks.0.max-edits: must be a whole number",
      );
      expect(problems(checks({ protect: "landmarks", distance: -1 }))).toBe(
        "mediators.0.checks.0.distance: can't be negative",
      );
      expect(problems(checks("spelling"))).toBe(
        "mediators.0.checks.0: must be one of: same-words-same-order, letters-only, { max-edits }, { protect: landmarks, distance }",
      );
      expect(problems(checks())).toBe("mediators.0.checks: needs at least one");
      expect(definitionSchema.safeParse(checks({ "max-edits": 0 })).success).toBe(true);
      expect(definitionSchema.safeParse(checks("letters-only")).success).toBe(true);
    });

    test("a filter has at least one entry, and flags or withholds", () => {
      expect(problems(mediated({ mediators: [spell, { ...screen, list: [] }] }))).toBe(
        "mediators.1.list: needs at least one word or phrase",
      );
      expect(problems(mediated({ mediators: [spell, { ...screen, messages: "block" }] }))).toBe(
        "mediators.1.messages: must be flag or withhold",
      );
    });
  });
});

describe("ending early and replacement", () => {
  const lobbyStage = { key: "lobby", step: "lobby" };
  const chat = { key: "chat", step: "activity", channel: "main", seconds: 300, start: "together" };
  const survey = {
    key: "survey",
    step: "questions",
    title: "Last",
    questions: [{ key: "more", kind: "text", text: "Anything?" }],
  };
  const page = { key: "debrief", step: "page", blocks: [] };
  const endStage = { key: "done", step: "end", blocks: [] };
  const flow = [lobbyStage, chat, survey, page, endStage];
  const with_ = (extra: Record<string, unknown>, own: unknown[] = flow) => ({
    ...base,
    flow: own,
    ...extra,
  });

  test("others can go to a stage, and reports and replace are off unless asked for", () => {
    const study = definitionSchema.parse(
      with_({ dropout: { graceSeconds: 60, others: { goTo: "survey" } } }),
    );
    expect(study.dropout.others).toEqual({ goTo: "survey" });
    expect(study.reports).toBeUndefined();
    expect(study.replace).toBeUndefined();
  });

  test("the words people are told after a move are the study's, or the defaults", () => {
    const plain = definitionSchema.parse(with_({}));
    expect(textsFor(plain, "en")).toMatchObject({
      partnerLeft: DEFAULT_PARTNER_LEFT_NOTICE,
      chatEnded: DEFAULT_CHAT_ENDED_NOTICE,
      reportConfirm: DEFAULT_REPORT_CONFIRM,
    });
    expect(DEFAULT_PARTNER_LEFT_NOTICE).toBe(
      "Your partner left the study, so the rounds have ended. You'll still be paid in full.",
    );
    // Written before these fields existed, a study still parses and gets the defaults.
    const old = definitionSchema.parse(
      with_({
        dropout: { graceSeconds: 60, others: { goTo: "survey" } },
        reports: { goTo: "survey" },
      }),
    );
    expect(textsFor(old, "en").chatEnded).toBe("The chat has ended.");
    const own = definitionSchema.parse(
      with_({
        dropout: { others: { goTo: "survey", notice: "Your partner has gone." } },
        reports: { goTo: "survey", notice: "That chat is over.", confirm: "Sure?" },
      }),
    );
    expect(textsFor(own, "en")).toMatchObject({
      partnerLeft: "Your partner has gone.",
      chatEnded: "That chat is over.",
      reportConfirm: "Sure?",
    });
    expect(problems(with_({ reports: { goTo: "survey", notice: "" } }))).toContain(
      "reports.notice: can't be empty",
    );
  });

  test("a goTo has to come after every activity, and be a questions, page or end stage", () => {
    expect(problems(with_({ dropout: { others: { goTo: "chat" } } }))).toContain(
      "dropout.others.goTo: has to name a questions, page or end stage",
    );
    expect(problems(with_({ dropout: { others: { goTo: "lobby" } } }))).toContain(
      "dropout.others.goTo: has to name a questions, page or end stage",
    );
    expect(problems(with_({ reports: { goTo: "nowhere" } }))).toContain(
      'reports.goTo: there\'s no stage called "nowhere"',
    );
    const early = [
      lobbyStage,
      { ...survey, key: "early" },
      chat,
      { ...chat, key: "chat-2" },
      survey,
      endStage,
    ];
    expect(problems(with_({ dropout: { others: { goTo: "early" } } }, early))).toContain(
      "dropout.others.goTo: has to come after every activity",
    );
    expect(
      definitionSchema.safeParse(with_({ dropout: { others: { goTo: "done" } } }, early)).success,
    ).toBe(true);
  });

  test("an empty goTo is refused", () => {
    expect(problems(with_({ dropout: { others: { goTo: "" } } }))).toContain(
      "dropout.others.goTo: can't be empty",
    );
    expect(problems(with_({ reports: { goTo: "" } }))).toContain("reports.goTo: can't be empty");
  });

  test("reports need a chat in the flow", () => {
    const noChat = [lobbyStage, survey, endStage];
    expect(problems(with_({ reports: { goTo: "survey" } }, noChat))).toContain(
      "reports: needs an activity in the flow",
    );
  });

  test("complete names questions stages, and a level's needs replace", () => {
    expect(problems(with_({ replace: { complete: ["debrief"] } }))).toContain(
      'replace.complete.0: "debrief" isn\'t a questions stage',
    );
    expect(problems(with_({ replace: { complete: ["nope"] } }))).toContain(
      'replace.complete.0: "nope" isn\'t a questions stage',
    );
    const design = (complete: string[]) => ({
      factors: [
        {
          key: "cell",
          levels: [{ key: "x", complete }, { key: "y" }],
        },
      ],
    });
    expect(problems({ ...with_({}), design: design(["survey"]) })).toContain(
      "design.factors.0.levels.0.complete: needs replace on the study",
    );
    expect(
      problems({ ...with_({ replace: { complete: [] } }), design: design(["debrief"]) }),
    ).toContain('design.factors.0.levels.0.complete.0: "debrief" isn\'t a questions stage');
    expect(
      definitionSchema.safeParse({
        ...with_({ replace: { complete: [] } }),
        design: design(["survey"]),
      }).success,
    ).toBe(true);
  });
});

describe("the Report's measures, holds and the away limit", () => {
  const view = { start: [0.1, 0.9], landmarks: [{ name: "Old Mill", at: [0.3, 0.7] }] };
  const set = { giver: { ...view, finish: [0.9, 0.1], route: [[0.1, 0.9]] }, follower: view };
  const rows = [
    { key: "you", text: "You" },
    { key: "partner", text: "Your partner" },
  ];
  const split = (changes: Record<string, unknown> = {}) => ({
    kind: "split",
    key: "own",
    text: "Divide 100 points.",
    total: 100,
    rows,
    ...changes,
  });
  const reply = {
    kind: "choice",
    key: "request",
    text: "Ask?",
    options: [
      { key: "yes", text: "Yes" },
      { key: "no", text: "No" },
    ],
  };
  const note = { kind: "text", key: "note", text: "A note?", optional: true, maxLength: 280 };
  const judge = (questions: unknown[], holds?: unknown[]) => ({
    step: "questions",
    key: "judge",
    title: "The round",
    questions,
    ...(holds && { holds }),
  });
  const hold = (changes: Record<string, unknown> = {}) => ({
    question: "note",
    until: "from-partner",
    label: "Your partner's note after round {round}:",
    ...changes,
  });
  const held = { step: "held", key: "from-partner", title: "From your partner", empty: "Nothing." };
  const after = (...stages: unknown[]) => [
    { step: "questions", key: "change", title: "Change", questions: [note] },
    { step: "score", key: "score" },
    ...stages,
  ];
  const study = (afterStages: unknown[], flow: unknown[] = [held], changes = {}) => ({
    ...base,
    roles: ["giver", "follower"],
    tasks: { map: { kind: "map", sets: { one: set } } },
    design: {
      factors: [
        {
          key: "cell",
          levels: [
            { key: "x", rounds: { "1": { map: "one" }, "2": { map: "one" } } },
            { key: "y", rounds: { "1": { map: "one" }, "2": { map: "one" } } },
          ],
        },
      ],
    },
    flow: [
      { key: "lobby", step: "lobby" },
      {
        key: "round",
        step: "rounds",
        channel: "main",
        seconds: 60,
        task: "map",
        practice: { map: "one" },
        count: 2,
        finish: "follower",
        after: afterStages,
      },
      ...flow,
      { key: "done", step: "end", blocks: [] },
    ],
    ...changes,
  });
  const reached = { reached: "You made it.", missed: "You did not." };
  const whole = () =>
    study(
      after(
        judge(
          [
            { kind: "number", key: "share", text: { ...reached }, min: 0, max: 100 },
            split({ text: reached }),
            reply,
            note,
          ],
          [hold({ question: "request", when: ["yes"] }), hold()],
        ),
      ),
    );

  test("a study shaped like the Report's map task is fine, and is written out for each round", () => {
    const parsed = definitionSchema.parse(whole());
    expect(parsed.flow.map((stage) => stage.key)).toEqual([
      "lobby",
      "round-0",
      "round-1",
      "change-1",
      "score-1",
      "judge-1",
      "round-2",
      "change-2",
      "score-2",
      "judge-2",
      "from-partner",
      "done",
    ]);
    // What was written out can be read again, as a frozen version is.
    expect(definitionSchema.safeParse(parsed).error).toBeUndefined();
  });

  test("a split needs two rows with their own keys, and a total its step divides", () => {
    const with_ = (question: unknown) => study(after(judge([question])));
    expect(problems(with_(split({ rows: [rows[0]] })))).toContain("needs at least two");
    expect(problems(with_(split({ rows: [rows[0], rows[0]] })))).toContain(
      'flow.1.after.2.questions.0: the key "you" is used twice',
    );
    expect(problems(with_(split({ total: 50, step: 20 })))).toContain(
      "flow.1.after.2.questions.0: the total has to be a multiple of the step",
    );
    expect(problems(with_(split({ total: 0 })))).toContain("must be more than 0");
    expect(
      definitionSchema.safeParse(with_(split({ total: 50, step: 5, unit: "cents" }))).success,
    ).toBe(true);
  });

  describe("bonuses from a money split", () => {
    const money = (changes: Record<string, unknown> = {}) =>
      split({
        key: "money",
        total: 50,
        step: 5,
        unit: "cents",
        text: "Split it.",
        ...changes,
      });
    const bonused = (bonuses: unknown, question: unknown = money(), changes = {}) =>
      study(after(judge([question])), [held], {
        recruit: { from: "prolific" },
        bonuses,
        ...changes,
      });
    const good = {
      limitUsd: 150,
      from: [{ question: "money", stage: "judge", rows: { you: "writer", partner: "other" } }],
    };
    const from = (changes: Record<string, unknown>) => ({
      ...good,
      from: [{ ...good.from[0], ...changes }],
    });

    test("a split in cents in a stage after the rounds is fine, and its stages are found", () => {
      const parsed = definitionSchema.parse(bonused(good));
      expect(bonusSources(parsed)).toEqual([
        {
          stageKeys: ["judge-1", "judge-2"],
          question: "money",
          rows: { you: "writer", partner: "other" },
        },
      ]);
      // Written out and read again, as a frozen version is.
      const frozen = definitionSchema.parse(JSON.parse(JSON.stringify(parsed)));
      expect(bonusSources(frozen)).toEqual(bonusSources(parsed));
    });

    test("a study without bonuses has no sources", () => {
      expect(bonusSources(definitionSchema.parse(whole()))).toEqual([]);
    });

    test("the question has to be a split in cents, in the stage", () => {
      expect(problems(bonused(good, money({ unit: "points" })))).toContain(
        'bonuses.from.0.question: "money" isn\'t a split in cents in the stage "judge"',
      );
      expect(problems(bonused(from({ question: "nope" })))).toContain(
        'bonuses.from.0.question: "nope" isn\'t a split in cents in the stage "judge"',
      );
      expect(problems(bonused(good, note))).toContain("bonuses.from.0.question");
    });

    test("the stage has to be a questions stage after the rounds", () => {
      const message =
        "bonuses.from.0.stage: \"survey\" isn't a questions stage in a rounds stage's `after`";
      expect(problems(bonused(from({ stage: "survey" })))).toContain(message);
      expect(problems(bonused(from({ stage: "score" })))).toContain(
        "bonuses.from.0.stage: \"score\" isn't a questions stage in a rounds stage's `after`",
      );
      expect(problems(bonused(from({ stage: "nope" })))).toContain("bonuses.from.0.stage");
    });

    test("the rows name every row of the split once, with exactly one writer", () => {
      expect(problems(bonused(from({ rows: { you: "writer" } })))).toContain(
        "bonuses.from.0.rows: has to name every row of the split, once: missing partner",
      );
      expect(
        problems(bonused(from({ rows: { you: "writer", partner: "other", ghost: "other" } }))),
      ).toContain("not rows of it: ghost");
      expect(problems(bonused(from({ rows: { you: "other", partner: "other" } })))).toContain(
        "bonuses.from.0.rows: needs exactly one writer row",
      );
      expect(problems(bonused(from({ rows: { you: "writer", partner: "writer" } })))).toContain(
        "bonuses.from.0.rows: needs exactly one writer row",
      );
    });

    test("other isn't allowed with more than two seats, for now", () => {
      const three = { seats: [{ key: "a" }, { key: "b" }, { key: "c" }] };
      expect(problems(bonused(good, money(), three))).toContain("more than two seats");
    });

    test("bonuses need Prolific", () => {
      expect(problems(bonused(good, money(), { recruit: undefined }))).toContain(
        "bonuses: are paid through Prolific, so the study needs recruit from prolific",
      );
      const byLink = { recruit: { from: "link", links: { finished: "https://p.example/" } } };
      expect(problems(bonused(good, money(), byLink))).toContain(
        "bonuses: are paid through Prolific, so the study needs recruit from prolific",
      );
    });

    test("the cap is more than 0 and at most 10000", () => {
      expect(problems(bonused({ ...good, limitUsd: 0 }))).toContain(
        "bonuses.limitUsd: must be more than 0",
      );
      expect(problems(bonused({ ...good, limitUsd: 10_001 }))).toContain(
        "bonuses.limitUsd: must be at most 10000",
      );
    });
  });

  test("a number needs its lowest point under its highest, with no limit on the range", () => {
    const with_ = (min: number, max: number) =>
      study(after(judge([{ kind: "number", key: "share", text: "How much?", min, max }])));
    expect(problems(with_(5, 5))).toBe(
      "flow.1.after.2.questions.0: the lowest number has to be under the highest",
    );
    expect(definitionSchema.safeParse(with_(0, 100)).success).toBe(true);
  });

  test("a text question's length limit is from 1 to 10000", () => {
    const with_ = (maxLength: number) => study(after(judge([{ ...note, maxLength }])));
    expect(problems(with_(0))).toContain("maxLength");
    expect(problems(with_(10001))).toContain("maxLength");
    expect(definitionSchema.safeParse(with_(10000)).success).toBe(true);
  });

  test("outcome text is only for questions after the score in a round", () => {
    const outcome = { kind: "number", key: "share", text: reached, min: 0, max: 100 };
    const message =
      "outcome text (reached, missed) can only be used after the score in a rounds stage's `after`";
    // Before the score.
    expect(problems(study([judge([outcome]), { step: "score", key: "score" }]))).toBe(
      `flow.1.after.0.questions.0.text: ${message}`,
    );
    // Before a round.
    expect(
      problems(
        study(after(), [held], {
          flow: [
            { key: "lobby", step: "lobby" },
            {
              key: "round",
              step: "rounds",
              channel: "main",
              seconds: 60,
              task: "map",
              practice: { map: "one" },
              count: 2,
              finish: "follower",
              before: { "2": [judge([outcome])] },
              after: after(),
            },
            held,
            { key: "done", step: "end", blocks: [] },
          ],
        }),
      ),
    ).toBe(`flow.1.before.2.0.questions.0.text: ${message}`);
    // Outside the rounds.
    expect(problems(study(after(), [judge([outcome])]))).toBe(
      `flow.2.questions.0.text: ${message}`,
    );
  });

  test("a hold names a question in its own stage, a text or a choice", () => {
    const with_ = (holds: unknown[]) =>
      study(
        after(
          judge([note, reply, { kind: "scale", key: "how", text: "How?", min: 1, max: 7 }], holds),
        ),
      );
    expect(problems(with_([hold({ question: "nope" })]))).toBe(
      'flow.1.after.2.holds.0.question: there is no question called "nope" in this stage',
    );
    expect(problems(with_([hold({ question: "how" })]))).toBe(
      "flow.1.after.2.holds.0.question: only a text or a choice question can be held",
    );
    expect(
      definitionSchema.safeParse(with_([hold(), hold({ question: "request", when: ["yes"] })]))
        .success,
    ).toBe(true);
  });

  test("when is for a choice, and names its options", () => {
    const with_ = (holds: unknown[]) => study(after(judge([note, reply], holds)));
    expect(problems(with_([hold({ when: ["yes"] })]))).toBe(
      "flow.1.after.2.holds.0.when: only a choice question can say when",
    );
    expect(problems(with_([hold({ question: "request", when: ["maybe"] })]))).toBe(
      'flow.1.after.2.holds.0.when.0: the question "request" has no option called "maybe"',
    );
  });

  test("a hold on a choice says when, or the partner learns nothing from it", () => {
    const with_ = (holds: unknown[]) => study(after(judge([note, reply], holds)));
    expect(problems(with_([hold({ question: "request" })]))).toBe(
      "flow.1.after.2.holds.0.when: a hold on a choice question must say which options it applies to, or the partner learns nothing from it",
    );
    expect(
      definitionSchema.safeParse(with_([hold({ question: "request", when: ["yes"] })])).success,
    ).toBe(true);
  });

  test("until names a held stage that comes later", () => {
    const hold_ = (until: string) => judge([note], [hold({ until })]);
    expect(problems(study(after(hold_("nope"))))).toBe(
      'flow.1.after.2.holds.0.until: there is no later held stage called "nope"',
    );
    // A stage that isn't a held stage.
    expect(problems(study(after(hold_("done"))))).toBe(
      'flow.1.after.2.holds.0.until: there is no later held stage called "done"',
    );
    // A held stage that comes first.
    expect(
      problems(
        study(after(hold_("from-partner")), [], {
          flow: [
            { key: "lobby", step: "lobby" },
            { ...held },
            { ...(whole().flow[1] as object), after: after(hold_("from-partner")) },
            { key: "done", step: "end", blocks: [] },
          ],
        }),
      ),
    ).toBe('flow.2.after.2.holds.0.until: there is no later held stage called "from-partner"');
  });

  test("a held stage needs a title and its empty line", () => {
    expect(problems(study(after(), [{ ...held, title: "" }]))).toContain("can't be empty");
    expect(problems(study(after(), [{ ...held, empty: "" }]))).toContain("can't be empty");
    expect(problems(study(after(), [{ step: "held", key: "from-partner", title: "T" }]))).toContain(
      "empty",
    );
  });

  test("a stage's kind lists held among the choices", () => {
    expect(problems({ ...base, flow: [{ key: "x", step: "nope" }] })).toContain(
      "must be one of: page, questions, lobby, activity, link, end, score, telling, check, held, withdraw, rounds",
    );
  });

  test("a filter can flag or withhold notes", () => {
    const filter = (notes: string) => ({
      ...base,
      mediators: [
        { kind: "filter", key: "screen", channel: "main", list: ["x"], messages: "flag", notes },
      ],
    });
    expect(definitionSchema.safeParse(filter("withhold")).success).toBe(true);
    expect(problems(filter("hide"))).toContain("must be flag or withhold");
  });

  test("the away limit is from 60 to 3600 seconds, and off unless set", () => {
    expect(
      definitionSchema.parse({ ...base, dropout: { awaySeconds: 600 } }).dropout.awaySeconds,
    ).toBe(600);
    expect(definitionSchema.parse(base).dropout.awaySeconds).toBeUndefined();
    expect(problems({ ...base, dropout: { awaySeconds: 59 } })).toBe(
      "dropout.awaySeconds: must be at least 60",
    );
    expect(problems({ ...base, dropout: { awaySeconds: 3601 } })).toBe(
      "dropout.awaySeconds: must be at most 3600",
    );
  });

  test("resolvedText gives the wording for the result, and the missed one when there is no score", () => {
    const plain = { kind: "text", key: "a", text: "Plain", optional: false } as const;
    const worded = { ...plain, text: reached };
    expect(resolvedText(plain, true)).toBe("Plain");
    expect(resolvedText(plain, null)).toBe("Plain");
    expect(resolvedText(worded, true)).toBe("You made it.");
    expect(resolvedText(worded, false)).toBe("You did not.");
    expect(resolvedText(worded, null)).toBe("You did not.");
  });
});

describe("withdrawal", () => {
  const page = [{ kind: "paragraph", spans: [{ text: "You can withdraw." }] }];
  const withdraw = (more: object = {}) => ({
    key: "withdraw",
    step: "withdraw",
    blocks: page,
    ...more,
  });
  const flow = (...middle: unknown[]) => [
    { key: "lobby", step: "lobby" },
    { key: "chat", step: "activity", channel: "main", seconds: 60 },
    ...middle,
    { key: "done", step: "end", blocks: [] },
  ];

  test("a withdraw stage after the last activity parses, with its buttons' defaults", () => {
    const study = definitionSchema.parse({ ...base, flow: flow(withdraw()) });
    expect(study.flow[2]).toEqual({
      key: "withdraw",
      step: "withdraw",
      blocks: page,
      keep: "Keep my answers",
      withdraw: "Withdraw my answers",
      confirm: "Withdraw everything you wrote? This can't be undone.",
    });
  });

  test("its buttons and the question before withdrawing can be the study's own", () => {
    const study = definitionSchema.parse({
      ...base,
      flow: flow(withdraw({ keep: "Keep", withdraw: "Withdraw", confirm: "Sure?" })),
    });
    expect(study.flow[2]).toMatchObject({ keep: "Keep", withdraw: "Withdraw", confirm: "Sure?" });
  });

  test("a withdraw stage needs its page", () => {
    expect(problems({ ...base, flow: flow({ key: "withdraw", step: "withdraw" }) })).toBe(
      "flow.2.blocks: is missing",
    );
  });

  test("a withdraw stage comes after the last activity, and only once", () => {
    expect(
      problems({
        ...base,
        flow: [
          { key: "lobby", step: "lobby" },
          withdraw(),
          { key: "chat", step: "activity", channel: "main", seconds: 60 },
          { key: "done", step: "end", blocks: [] },
        ],
      }),
    ).toBe("flow.1: a withdraw stage has to come after the lobby and the last activity");
    // With no activity, it still has to come after the lobby: only a seat is ever on one.
    expect(
      problems({
        ...base,
        flow: [
          withdraw(),
          { key: "lobby", step: "lobby" },
          { key: "done", step: "end", blocks: [] },
        ],
      }),
    ).toBe("flow.0: a withdraw stage has to come after the lobby and the last activity");
    expect(problems({ ...base, flow: flow(withdraw(), withdraw({ key: "again" })) })).toBe(
      "flow: can have only one withdraw stage",
    );
  });

  test("a study without one is unchanged", () => {
    expect(definitionSchema.parse({ ...base, flow: flow() }).flow.map((s) => s.step)).toEqual([
      "lobby",
      "activity",
      "end",
    ]);
  });
});
