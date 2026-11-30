import { z } from "zod";
import type { DelayRule } from "./delay.ts";

/**
 * A study as it's frozen into a version: everything a world needs, with the text of its pages and
 * questions inside. The files a researcher writes are read into this shape by `study-files`, and
 * nothing else knows how the files are laid out.
 */

const key = (what: string) =>
  z
    .string(`${what} is missing`)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "must be lowercase letters, digits and hyphens");

const wholeMs = z.int("must be a whole number of milliseconds").nonnegative("can't be negative");

const delaySchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({ kind: z.literal("none") }),
    z.strictObject({ kind: z.literal("fixed"), ms: wholeMs }),
    z.strictObject({
      kind: z.literal("by-length"),
      baseMs: wholeMs,
      perCharMs: wholeMs,
      capMs: wholeMs,
    }),
  ],
  "must be one of: none, fixed, by-length",
) satisfies z.ZodType<DelayRule>;

/** A run of text on a page, with the marks on it. */
const spanSchema = z.strictObject({
  text: z.string(),
  bold: z.literal(true).optional(),
  italic: z.literal(true).optional(),
  href: z.string().optional(),
});
export type Span = z.infer<typeof spanSchema>;

/** One piece of a page. Pages are kept as these, not as Markdown, so the app never parses any. */
export const blockSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("heading"),
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    spans: z.array(spanSchema),
  }),
  z.strictObject({ kind: z.literal("paragraph"), spans: z.array(spanSchema) }),
  z.strictObject({
    kind: z.literal("list"),
    ordered: z.boolean(),
    items: z.array(z.array(spanSchema)),
  }),
]);
export type PageBlock = z.infer<typeof blockSchema>;

const asked = {
  key: key("its key"),
  text: z.string("its text is missing").min(1, "its text can't be empty"),
  optional: z.boolean().default(false),
};

export const questionSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({
      ...asked,
      kind: z.literal("scale"),
      min: z.int("must be a whole number"),
      max: z.int("must be a whole number"),
      minLabel: z.string().optional(),
      maxLabel: z.string().optional(),
    }),
    z.strictObject({
      ...asked,
      kind: z.literal("choice"),
      options: z
        .array(z.strictObject({ key: key("its key"), text: z.string().min(1) }), "is missing")
        .min(2, "needs at least two"),
    }),
    z.strictObject({ ...asked, kind: z.literal("text") }),
  ],
  "must be one of: scale, choice, text",
);
export type Question = z.infer<typeof questionSchema>;

const blocks = z.array(blockSchema, "is missing");
const button = z.string().min(1, "can't be empty").max(40, "is too long").default("Continue");

const stageSchema = z.discriminatedUnion(
  "step",
  [
    z.strictObject({
      key: key("its key"),
      step: z.literal("page"),
      blocks,
      button,
      /** A second button that ends the session as `declined`, as on a consent page. */
      decline: z.string().min(1, "can't be empty").max(40, "is too long").optional(),
    }),
    z.strictObject({
      key: key("its key"),
      step: z.literal("questions"),
      title: z.string("is missing").min(1, "can't be empty"),
      questions: z.array(questionSchema, "is missing").min(1, "needs at least one"),
    }),
    z.strictObject({
      key: key("its key"),
      step: z.literal("activity"),
      channel: z.string("is missing"),
      /** How long it runs. With none, it stays open. */
      seconds: z
        .int("must be a whole number of seconds")
        .positive("must be more than 0")
        .nullable()
        .default(null),
      /** `together` waits until every seat in the world has arrived. `first` starts at once. */
      start: z.enum(["together", "first"], "must be together or first").default("first"),
    }),
    z.strictObject({
      key: key("its key"),
      step: z.literal("link"),
      blocks,
      button,
      url: z.string("is missing"),
    }),
    z.strictObject({ key: key("its key"), step: z.literal("end"), blocks }),
  ],
  "must be one of: page, questions, activity, link, end",
);
export type Stage = z.infer<typeof stageSchema>;

/**
 * The ways a session can end. `finished` is reaching the flow's end stage. The lobby adds the
 * rest: nobody to be paired with, a partner who left, and leaving.
 */
export const ENDINGS = ["finished", "declined"] as const;
export type Ending = (typeof ENDINGS)[number];

/** Where a study's people come from, and how they're told Prolific they're done. */
const recruitSchema = z.strictObject({
  from: z.literal("prolific", "must be prolific, the only place so far"),
  /** `each`: a completion code for every ending. `one`: a single code, for people who finish. */
  codes: z.enum(["each", "one"], "must be each or one").default("each"),
});

/** What a member can see or do. Each is on or off for a seat. */
export const FEATURE_KEYS = ["typingIndicator", "onlineStatus", "timer", "messageLabels"] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];

const switches = z
  .strictObject({
    typingIndicator: z.boolean().optional(),
    onlineStatus: z.boolean().optional(),
    timer: z.boolean().optional(),
    messageLabels: z.boolean().optional(),
  })
  .default({});

/** One value of a factor, and what it changes for the worlds that get it. */
const levelSchema = z.strictObject({
  key: key("its key"),
  /** For every seat in the world. */
  features: switches,
  /** For one seat, by its key. */
  seats: z.record(z.string(), z.strictObject({ features: switches })).default({}),
});

/** The most cells a study can have. More than this is nearly always a mistake in the file. */
export const MAX_CELLS = 64;

/**
 * The conditions, declared once. Every combination of one level from each factor is a cell, and
 * each world gets one cell.
 */
const designSchema = z.strictObject({
  factors: z.array(
    z.strictObject({
      key: key("its key"),
      levels: z.array(levelSchema, "is missing"),
    }),
    "is missing",
  ),
  /** How worlds are given cells: in shuffled blocks that hold each cell equally, or at random. */
  fill: z
    .discriminatedUnion(
      "kind",
      [
        z.strictObject({
          kind: z.literal("blocks"),
          size: z.int("must be a whole number").positive("must be more than 0"),
        }),
        z.strictObject({ kind: z.literal("random") }),
      ],
      "must be one of: blocks, random",
    )
    .default({ kind: "random" }),
});

const DEFAULT_ACCENT = "#1F5FBF";

const filesSchema = z.strictObject({
  name: key("the name"),
  title: z.string("is missing").min(1, "can't be empty"),
  platform: z
    .strictObject({
      template: z.literal("plain", "must be plain, the only template so far").default("plain"),
      /** The one colour a study chooses. */
      accent: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, "must be a colour like #1F5FBF")
        .default(DEFAULT_ACCENT),
      features: switches,
    })
    .default({ template: "plain", accent: DEFAULT_ACCENT, features: {} }),
  seats: z
    .array(
      z.strictObject({
        /** The seat's fixed name in the study's files. Roles, which can move, come with rounds. */
        key: key("its key"),
        // Study files written before step 3 said `role`.
        role: z.never("`role` is now `key`").optional(),
        /** What other seats are shown in place of "Your partner". */
        name: z.string().min(1).max(40).nullable().default(null),
        features: switches,
      }),
      "is missing",
    )
    .min(2, "needs at least two"),
  channels: z
    .array(
      z.strictObject({
        key: z.string().min(1),
        /** Shown on every message in the channel, to seats with message labels on. */
        label: z.string().min(1).max(80).nullable().default(null),
      }),
      "is missing",
    )
    .min(1, "needs at least one"),
  delay: delaySchema.default({ kind: "none" }),
  /** A message never arrives before an earlier one from the same sender. */
  keepOrder: z.boolean().default(true),
  flow: z.array(stageSchema).min(1, "needs at least one stage").optional(),
  design: designSchema.optional(),
  recruit: recruitSchema.optional(),
  /** What someone is shown when their session ends some way other than finishing. */
  endings: z.strictObject({ declined: z.strictObject({ blocks }).optional() }).optional(),
});

type Problem = (path: (string | number)[], message: string) => void;

function twice(values: string[]): string[] {
  return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))];
}

function checkQuestion(question: Question, path: (string | number)[], problem: Problem): void {
  if (question.kind === "scale") {
    if (question.min >= question.max) {
      problem(path, "the lowest point has to be under the highest");
    } else if (question.max - question.min > 10) {
      problem(path, "a scale can have at most eleven points");
    }
  }
  if (question.kind === "choice") {
    for (const used of twice(question.options.map((option) => option.key))) {
      problem([...path, "options"], `the key "${used}" is used twice`);
    }
  }
}

function checkDesign(
  design: z.infer<typeof designSchema>,
  seats: { key: string }[],
  problem: Problem,
): void {
  // Sizes are checked here, not in the schema, so that one mistake doesn't hide the others:
  // a schema that fails on a size stops before any of these checks run.
  if (design.factors.length === 0) problem(["design", "factors"], "needs at least one factor");
  for (const used of twice(design.factors.map((factor) => factor.key))) {
    problem(["design", "factors"], `the key "${used}" is used twice`);
  }
  design.factors.forEach((factor, at) => {
    const path = ["design", "factors", at, "levels"];
    if (factor.levels.length < 2) problem(path, "needs at least two levels");
    for (const used of twice(factor.levels.map((level) => level.key))) {
      problem(path, `the key "${used}" is used twice`);
    }
    factor.levels.forEach((level, levelAt) => {
      for (const seat of Object.keys(level.seats)) {
        if (!seats.some((known) => known.key === seat)) {
          problem([...path, levelAt, "seats", seat], `there's no seat called "${seat}"`);
        }
      }
    });
  });

  const count = design.factors.reduce((product, factor) => product * factor.levels.length, 1);
  if (count > MAX_CELLS) {
    problem(["design"], `makes ${count} cells, and the most a study can have is ${MAX_CELLS}`);
  } else if (design.fill.kind === "blocks" && design.fill.size % count !== 0) {
    problem(
      ["design", "fill", "size"],
      `a block of ${design.fill.size} can't hold ${count} cells evenly`,
    );
  }
}

function endingsIn(flow: Stage[]): Ending[] {
  const found: Ending[] = [];
  if (flow.some((stage) => stage.step === "end")) found.push("finished");
  if (flow.some((stage) => stage.step === "page" && stage.decline)) found.push("declined");
  return found;
}

/** The mistakes that span more than one field. */
function check(study: z.infer<typeof filesSchema> & { flow: Stage[] }, problem: Problem): void {
  if (twice(study.seats.map((seat) => seat.key)).length > 0) {
    problem(["seats"], "has a key used twice");
  }
  if (twice(study.channels.map((channel) => channel.key)).length > 0) {
    problem(["channels"], "has a key used twice");
  }
  if (study.design) checkDesign(study.design, study.seats, problem);

  for (const used of twice(study.flow.map((stage) => stage.key))) {
    problem(["flow"], `the key "${used}" is used twice`);
  }

  if (study.flow.filter((stage) => stage.step === "activity").length > 1) {
    // The app keeps one conversation on screen. Until rounds exist, a second activity would
    // open showing the first one's messages.
    problem(["flow"], "can have only one activity for now");
  }

  const reachable = endingsIn(study.flow);
  if (study.recruit && !reachable.includes("finished")) {
    problem(["recruit"], "the flow needs an end stage, which is where a completion code is given");
  }
  if (study.endings?.declined && !reachable.includes("declined")) {
    problem(["endings", "declined"], "no page has a decline button, so nobody can end this way");
  }

  study.flow.forEach((stage, index) => {
    const path = ["flow", index];
    const last = index === study.flow.length - 1;
    if (stage.step === "end" && !last) problem(path, "an end stage has to be the last one");
    if (last && stage.step !== "end" && stage.step !== "activity") {
      // After a page or questions there has to be somewhere to go.
      problem(path, "the last stage has to be an end or an activity");
    }
    if (!last && stage.step === "activity" && stage.seconds === null) {
      // Only its time running out ends a chat, so without one nobody could ever leave it.
      problem(path, "an activity that isn't the last stage needs a time limit (seconds)");
    }
    if (last && stage.step === "activity" && stage.seconds !== null) {
      // When its time is up, everyone on it has to have somewhere to go.
      problem(path, "an activity with a time limit can't be the last stage");
    }
    if (stage.step === "activity" && !study.channels.some((c) => c.key === stage.channel)) {
      problem(path, `there's no channel called "${stage.channel}"`);
    }
    if (stage.step === "link") {
      if (!/^https?:\/\//.test(stage.url)) {
        problem([...path, "url"], "must start with http:// or https://");
      } else if (!stage.url.includes("{seat}")) {
        // Without the seat's id the survey's answers can't be joined to this study's data.
        problem([...path, "url"], "must contain {seat}, so the survey knows who answered");
      } else if (stage.url.includes("{externalId}") && !study.recruit) {
        problem(
          [...path, "url"],
          "{externalId} needs a recruit section, which says where the id comes from",
        );
      }
    }
    if (stage.step === "questions") {
      for (const used of twice(stage.questions.map((question) => question.key))) {
        problem([...path, "questions"], `the key "${used}" is used twice`);
      }
      stage.questions.forEach((question, at) => {
        checkQuestion(question, [...path, "questions", at], problem);
      });
    }
  });
}

export const definitionSchema = filesSchema
  .transform((study) => ({
    ...study,
    // A study that says nothing about its flow is one chat that stays open.
    flow: study.flow ?? [
      {
        key: "chat",
        step: "activity" as const,
        channel: study.channels[0]?.key ?? "",
        seconds: null,
        start: "first" as const,
      },
    ],
  }))
  .superRefine((study, context) => {
    check(study, (path, message) => context.addIssue({ code: "custom", path, message }));
  });

export type StudyDefinition = z.infer<typeof definitionSchema>;

/** The ways a session of this study can end. */
export function endingsOf(study: StudyDefinition): Ending[] {
  return endingsIn(study.flow);
}
