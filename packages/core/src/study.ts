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
    z.strictObject({ key: key("its key"), step: z.literal("page"), blocks, button }),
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

/** The mistakes that span more than one field. */
function check(study: z.infer<typeof filesSchema> & { flow: Stage[] }, problem: Problem): void {
  if (twice(study.seats.map((seat) => seat.key)).length > 0) {
    problem(["seats"], "has a key used twice");
  }
  if (twice(study.channels.map((channel) => channel.key)).length > 0) {
    problem(["channels"], "has a key used twice");
  }
  for (const used of twice(study.flow.map((stage) => stage.key))) {
    problem(["flow"], `the key "${used}" is used twice`);
  }

  if (study.flow.filter((stage) => stage.step === "activity").length > 1) {
    // The app keeps one conversation on screen. Until rounds exist, a second activity would
    // open showing the first one's messages.
    problem(["flow"], "can have only one activity for now");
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
