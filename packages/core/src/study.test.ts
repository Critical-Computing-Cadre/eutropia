import { expect, test } from "vitest";
import { definitionSchema, endingsOf, lobbyOf, soloStages, warningsOf } from "./study.ts";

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
  expect(study.channels).toEqual([{ key: "main", label: null }]);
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
    platform: { features: { reactions: true } },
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
  expect(text).toContain("reactions");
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

test("one activity for now: a second would show the first one's messages", () => {
  const flow = [
    { key: "one", step: "activity", channel: "main", seconds: 60 },
    { key: "two", step: "activity", channel: "main", seconds: 60 },
    { key: "done", step: "end", blocks: [] },
  ];
  expect(problems({ ...base, flow })).toContain("only one activity");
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
    { key: "shown", features: {}, seats: {} },
    {
      key: "hidden",
      features: { messageLabels: false },
      seats: { b: { features: { timer: true } } },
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
      factors: [
        { key: "f", levels: [{ key: "on", features: { reactions: true } }, { key: "off" }] },
      ],
    }),
  );
  expect(found).toContain("design.factors.0.levels.0.features");
  expect(found).toContain("reactions");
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
  expect(one.recruit?.codes).toBe("one");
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
    "recruit.from: must be prolific, the only place so far",
  );
  expect(problems({ ...base, recruit: { from: "prolific", codes: "two" }, flow: [end] })).toBe(
    "recruit.codes: must be each or one",
  );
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
    "dropout.others: must be end or continue",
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
