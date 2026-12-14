import { expect, test } from "vitest";
import type { Cell } from "./design.ts";
import { scriptFor, scriptLineTimes } from "./scripts.ts";
import { definitionSchema, type Stage } from "./study.ts";

const png = { file: "media/x.png", type: "image/png", sha256: "ab".repeat(32), bytes: 10 };

/** Two scripted members and one person, four short rounds without a task, in a Latin square. */
function group(more: object = {}, script: object = {}) {
  const line = (text: string) => ({
    group: { name: "Cousins" },
    cast: { m1: { name: "Priya" }, m2: { name: "Arjun" } },
    lines: [
      { at: 2, seat: "m1", text },
      { at: 5, seat: "m2", kind: "image", image: "ai", text: "I asked an AI" },
      {
        at: 10,
        seat: "m1",
        text: "Should I send it?",
        window: { seconds: 30, quick: [{ key: "dont", text: "Don't" }] },
      },
      { after: "window", at: 2, seat: "m2", text: "ok gotta go" },
    ],
    ...script,
  });
  return {
    name: "group",
    title: "Group",
    seats: [{ key: "me" }, { key: "m1", scripted: true }, { key: "m2", scripted: true }],
    channels: [{ key: "main" }],
    media: { ai: png },
    scripts: {
      "r1-ai": line("one, AI"),
      "r1-fc": line("one, fact-check"),
      "r2-ai": line("two, AI"),
      "r2-fc": line("two, fact-check"),
    },
    design: {
      factors: [
        {
          key: "row",
          levels: [
            {
              key: "a",
              rounds: { "1": { script: "r1-{source}" }, "2": { script: "r2-{source}" } },
            },
            {
              key: "b",
              rounds: { "1": { script: "r2-{source}" }, "2": { script: "r1-{source}" } },
            },
          ],
        },
        { key: "source", levels: [{ key: "ai" }, { key: "fc" }] },
      ],
    },
    flow: [
      {
        key: "round",
        step: "rounds",
        channel: "main",
        seconds: 60,
        start: "first",
        count: 2,
      },
      { key: "debrief", step: "page", blocks: [] },
      { key: "done", step: "end", blocks: [] },
    ],
    tellings: { debrief: "debrief" },
    ...more,
  };
}

function problems(raw: unknown): string {
  const result = definitionSchema.safeParse(raw);
  if (result.success) throw new Error("expected problems");
  return result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n");
}

const roundOf = (stages: Stage[], key: string) => {
  const stage = stages.find((candidate) => candidate.key === key);
  if (!stage) throw new Error(`no ${key}`);
  return stage;
};

test("a round needs no task, and each cell's round gets the script its levels name", () => {
  const study = definitionSchema.parse(group());
  const one = roundOf(study.flow, "round-1");
  expect(one).toMatchObject({ step: "activity", round: { number: 1 } });
  expect(one).not.toHaveProperty("task");
  const cell = (row: string, source: string): Cell => ({
    key: `${row}.${source}`,
    levels: { row, source },
  });
  const said = (c: Cell, key: string) =>
    scriptFor(study, c, roundOf(study.flow, key))?.lines[0]?.text;
  expect(said(cell("a", "ai"), "round-1")).toBe("one, AI");
  expect(said(cell("a", "fc"), "round-2")).toBe("two, fact-check");
  expect(said(cell("b", "ai"), "round-1")).toBe("two, AI");
  expect(said(cell("b", "fc"), "round-2")).toBe("one, fact-check");
});

test("a line's time counts from the round's start, or from the end of the window", () => {
  const study = definitionSchema.parse(group());
  const script = scriptFor(
    study,
    { key: "a.ai", levels: { row: "a", source: "ai" } },
    roundOf(study.flow, "round-1"),
  );
  if (!script) throw new Error("no script");
  expect(scriptLineTimes(script)).toEqual([2, 5, 10, 42]);
});

test("every cell's script has to exist, with lines only for scripted seats in its cast", () => {
  const raw = group(
    {},
    {
      lines: [
        { at: 2, seat: "me", text: "hi" },
        { at: 3, seat: "m9", text: "hi" },
      ],
    },
  );
  // Row a's first round names a script that isn't there.
  const said = problems(JSON.parse(JSON.stringify(raw).replace('"r1-{source}"', '"r9-{source}"')));
  expect(said).toContain(
    'design.factors.0.levels.0.rounds.1.script: in the cell a.ai this is "r9-ai", and there\'s no script called that',
  );
  expect(said).toContain("scripts.r1-ai.lines.0.seat: me isn't a scripted seat");
  expect(said).toContain("scripts.r1-ai.lines.1.seat: m9 isn't a scripted seat");
});

test("a script's images and cards exist, its times fit the round, and it opens one window at most", () => {
  const said = problems(
    group(
      {},
      {
        lines: [
          { at: 2, seat: "m1", kind: "image", image: "nope" },
          { at: 3, seat: "m1", kind: "card", card: "nope" },
          { at: 70, seat: "m1", text: "too late" },
          { at: 10, seat: "m1", text: "?", window: { seconds: 45 } },
          { at: 20, seat: "m2", text: "??", window: { seconds: 5 } },
          { after: "window", at: 10, seat: "m2", text: "bye" },
        ],
      },
    ),
  );
  expect(said).toContain('scripts.r1-ai.lines.0.image: there\'s no image called "nope" in media');
  expect(said).toContain('scripts.r1-ai.lines.1.card: there\'s no card called "nope" in cards');
  expect(said).toContain("scripts.r1-ai.lines.2.at: comes at 70 seconds, after round-1 ends at 60");
  expect(said).toContain("scripts.r1-ai.lines.4.window: a round can open only one window");
  expect(said).toContain("scripts.r1-ai.lines.5.at: comes at 65 seconds, after round-1 ends at 60");
});

test("a line after the window needs a window, and an image line needs its image", () => {
  const said = problems(
    group(
      {},
      {
        lines: [
          { at: 2, seat: "m1", kind: "image" },
          { after: "window", at: 1, seat: "m1", text: "bye" },
        ],
      },
    ),
  );
  expect(said).toContain("scripts.r1-ai.lines.0.image: an image line needs its image");
  expect(said).toContain(
    "scripts.r1-ai.lines.1.after: there's no window in this script to come after",
  );
});

test("scripted members presented as people need a debrief", () => {
  const { tellings: _, ...without } = group();
  expect(problems(without)).toContain(
    "seats: scripted seats are presented as people, which is deception, so the study needs tellings.debrief",
  );
});

test("a study with scripted seats has one seat for a person, and a scripted seat has no agent", () => {
  const raw = group();
  const said = problems({
    ...raw,
    seats: [
      { key: "me" },
      { key: "you" },
      { key: "m1", scripted: true, agent: "bot" },
      { key: "m2", scripted: true },
    ],
  });
  expect(said).toContain(
    "seats: a study with scripted seats has exactly one seat for a person, and this has 2",
  );
  expect(said).toContain(
    "seats.2.agent: a scripted seat posts its script, so it can't have an agent",
  );
});

test("a rounds stage can name the script of its rounds, and it has to exist", () => {
  const { design: _, ...raw } = group();
  const flow = [
    {
      key: "round",
      step: "rounds",
      channel: "main",
      seconds: 60,
      start: "first",
      count: 1,
      script: "r1-ai",
    },
    ...raw.flow.slice(1),
  ];
  const study = definitionSchema.parse({ ...raw, flow });
  const one = roundOf(study.flow, "round-1");
  expect(scriptFor(study, { key: "all", levels: {} }, one)?.lines[0]?.text).toBe("one, AI");
  const said = problems({ ...raw, flow: [{ ...flow[0], script: "nope" }, ...flow.slice(1)] });
  expect(said).toContain(
    "flow.0.script: round-1's script is \"nope\", and there's no script called that",
  );
});

test("a script can set the scene before the person joins, and how many unread the list shows", () => {
  const study = definitionSchema.parse(
    group({}, { before: [{ date: "Today" }, { system: "Priya added you" }], unread: 3 }),
  );
  expect(study.scripts?.["r1-ai"]).toMatchObject({
    before: [{ date: "Today" }, { system: "Priya added you" }],
    unread: 3,
  });
  // Left out, nothing before, and one unread.
  const plain = definitionSchema.parse(group());
  expect(plain.scripts?.["r1-ai"]).toMatchObject({ before: [], unread: 1 });
  expect(problems(group({}, { before: [{ date: "Today", system: "both" }] }))).toContain(
    "before.0",
  );
});

test("the study's other chats are made up, each with a name and a last line, and an avatar it has", () => {
  const chats = [
    { key: "family", name: "Family ❤️", last: "Mummy: Khana kha liya?", time: "6:12 pm" },
    { key: "office", name: "Office", last: "Meeting moved to 3", avatar: "ai" },
  ];
  expect(definitionSchema.parse(group({ chats })).chats).toEqual(chats);
  expect(
    problems(group({ chats: [{ key: "x", name: "X", last: "hi", avatar: "nowhere" }] })),
  ).toContain('chats.0.avatar: there\'s no image called "nowhere" in media');
  expect(
    problems(
      group({
        chats: [
          { key: "x", name: "X", last: "a" },
          { key: "x", name: "Y", last: "b" },
        ],
      }),
    ),
  ).toContain('the key "x" is used twice');
});

test("a name that's too long says so, not that it's missing", () => {
  const long = "x".repeat(61);
  const said = problems(
    group(
      { chats: [{ key: "x", name: long, last: "hi" }] },
      { group: { name: long }, cast: { m1: { name: "Priya" }, m2: { name: long } } },
    ),
  );
  expect(said).toContain("chats.0.name: must be at most 60 characters");
  expect(said).toContain("scripts.r1-ai.group.name: must be at most 60 characters");
  expect(said).toContain("scripts.r1-ai.cast.m2.name: must be at most 60 characters");
  expect(said).not.toContain("is missing");
});

test("members react and reply to an earlier line, or react to the person's answer", () => {
  const lines = [
    { at: 2, seat: "m1", text: "did you see this?" },
    { at: 5, seat: "m2", react: { to: 0, with: "😂" } },
    { at: 6, seat: "m2", text: "this one?", reply: 0 },
    {
      at: 10,
      seat: "m1",
      text: "Should I send it?",
      window: { seconds: 30, quick: [{ key: "dont", text: "Don't" }] },
    },
    { after: "window", at: 1, seat: "m1", react: { to: "answer", with: "👍" } },
  ];
  const study = definitionSchema.parse(group({}, { lines }));
  expect(study.scripts?.["r1-ai"]?.lines[1]).toMatchObject({ react: { to: 0, with: "😂" } });
  expect(study.scripts?.["r1-ai"]?.lines[2]).toMatchObject({ reply: 0 });
  expect(definitionSchema.safeParse(group({}, { lines })).success).toBe(true);

  // Past the script's lines, or not before the line itself.
  const past = [{ at: 2, seat: "m1", react: { to: 4, with: "😂" } }, ...lines.slice(3)];
  expect(problems(group({}, { lines: past }))).toContain(
    "lines.0.react.to: the script has no line 4 before this one",
  );
  const later = [{ at: 2, seat: "m1", text: "first", reply: 1 }, ...lines.slice(3)];
  expect(problems(group({}, { lines: later }))).toContain(
    "lines.0.reply: the script has no line 1 before this one",
  );
  // A reaction has nothing to say: no words, picture or question.
  const worded = [{ at: 2, seat: "m1", text: "hi", react: { to: 0, with: "😂" } }];
  expect(problems(group({}, { lines: [lines[0], ...worded, ...lines.slice(3)] }))).toContain(
    "lines.1.react: a reaction line has no words, image, card or window",
  );
});

test("a script's lines come in their order, so none is timed before the line above it", () => {
  // A line waits for the one before it, so a reaction timed before its line would come late.
  const lines = [
    { at: 8, seat: "m1", text: "did you see this?" },
    { at: 5, seat: "m2", react: { to: 0, with: "😂" } },
    { at: 8, seat: "m2", text: "same time is fine" },
    {
      at: 10,
      seat: "m1",
      text: "Should I send it?",
      window: { seconds: 30, quick: [{ key: "dont", text: "Don't" }] },
    },
    { after: "window", at: 1, seat: "m1", text: "bye" },
    { at: 20, seat: "m2", text: "comes after the window's line, but before it closes" },
  ];
  const said = problems(group({}, { lines }));
  expect(said).toContain(
    "scripts.r1-ai.lines.1.at: comes at 5 seconds, before the line above it at 8, and lines come in order",
  );
  expect(said).toContain(
    "scripts.r1-ai.lines.5.at: comes at 20 seconds, before the line above it at 41, and lines come in order",
  );
  expect(said).not.toContain("lines.2.at");
});

test("a reaction to the answer needs the script's window, and comes after it", () => {
  const lines = [
    { at: 2, seat: "m1", text: "did you see this?" },
    { at: 5, seat: "m2", react: { to: "answer", with: "👍" } },
  ];
  expect(problems(group({}, { lines }))).toContain(
    "lines.1.react.to: a reaction to the answer comes after: window",
  );
});

const article = {
  headline: "The library's fees are waived",
  outlet: "Check Desk",
  date: "9 December 2026",
  body: [{ kind: "paragraph", spans: [{ text: "The library said so." }] }],
};

test("in the Messenger look, a card opens its article, which each language the study uses has", () => {
  const messenger = { platform: { template: "messenger" }, language: "en" };
  const card = { title: "Fees waived", site: "Check Desk" };
  const study = definitionSchema.parse(
    group({ ...messenger, cards: { fc: { ...card, article: { en: article } } } }),
  );
  expect(study.cards?.fc?.article?.en?.headline).toBe("The library's fees are waived");
  expect(problems(group({ ...messenger, cards: { fc: card } }))).toContain(
    "cards.fc.article: needs an article in en, since a card opens one (platform.links)",
  );
  // With links: notice, a card opens nothing, so needs no article; nor does a Plain study's.
  const notice = { platform: { template: "messenger", links: "notice" }, language: "en" };
  expect(definitionSchema.safeParse(group({ ...notice, cards: { fc: card } })).success).toBe(true);
  expect(definitionSchema.safeParse(group({ cards: { fc: card } })).success).toBe(true);
});
