import { mapSetSchema } from "@eutropia/tasks";
import { z } from "zod";
import { blockSchema } from "./blocks.ts";
import { deceptionOf, unbackedClaims } from "./channels.ts";

import { IMAGE_TYPES } from "./content.ts";
import type { DelayRule } from "./delay.ts";
import { interfaceTexts } from "./interface-texts.ts";
import { expandRounds, type PlacedStage, placeStages } from "./rounds.ts";
import { checkScripts, scriptSchema } from "./scripts.ts";
import { languagesOf, slotsOf } from "./texts.ts";

// Page blocks have a file of their own, which content.ts can use without a cycle.
export { blockSchema, type PageBlock, type Span } from "./blocks.ts";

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

const words = z.string("its text is missing").min(1, "its text can't be empty");

/**
 * What a question asks. In a questions stage that follows a round's score, it can instead be two
 * wordings, one for a round that reached its goal and one for a round that didn't.
 */
const questionText = z.union(
  [words, z.strictObject({ reached: words, missed: words })],
  "its text is missing",
);

const asked = {
  key: key("its key"),
  text: questionText,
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
    z.strictObject({
      ...asked,
      kind: z.literal("text"),
      /** The most characters that can be written. */
      maxLength: z
        .int("must be a whole number")
        .min(1, "must be at least 1")
        .max(10_000, "must be at most 10000")
        .optional(),
    }),
    /** A whole number in any range, unlike a scale, which has at most eleven points. */
    z.strictObject({
      ...asked,
      kind: z.literal("number"),
      min: z.int("must be a whole number"),
      max: z.int("must be a whole number"),
      minLabel: z.string().optional(),
      maxLabel: z.string().optional(),
    }),
    /** A total shared out among rows. An answer gives every row a whole number of steps. */
    z.strictObject({
      ...asked,
      kind: z.literal("split"),
      rows: z
        .array(
          z.strictObject({ key: key("its key"), text: z.string().min(1, "can't be empty") }),
          "is missing",
        )
        .min(2, "needs at least two"),
      total: z.int("must be a whole number").positive("must be more than 0"),
      step: z.int("must be a whole number").positive("must be more than 0").default(1),
      unit: z.enum(["points", "cents"], "must be points or cents").default("points"),
    }),
  ],
  "must be one of: scale, choice, text, number, split",
);
export type Question = z.infer<typeof questionSchema>;

/**
 * The wording of a question for a round's result. `reached` is whether the round's goal was
 * reached; null when there's no score to say. Then the `missed` wording is used: it's the one
 * that claims nothing about success, so it's the safe one when the result isn't known.
 */
export function resolvedText(question: Pick<Question, "text">, reached: boolean | null): string {
  const text = question.text;
  if (typeof text === "string") return text;
  return reached === true ? text.reached : text.missed;
}

/** A person's answer to a held question is kept for their partner, to be read at `until`. */
const holdSchema = z.strictObject({
  /** A text or choice question in the same stage. */
  question: z.string("is missing"),
  /** A held stage later in the flow, where it's shown. */
  until: z.string("is missing"),
  /** What it's introduced with. `{round}` is the round's number. */
  label: z.string("is missing").min(1, "can't be empty"),
  /** For a choice: only these options are held, and the others aren't. */
  when: z.array(key("an option")).min(1, "needs at least one").optional(),
});

const blocks = z.array(blockSchema, "is missing");
const DEFAULT_WAIT_SECONDS = 300;
/** The key of the lobby a study is given when its flow doesn't have one. */
export const LOBBY_KEY = "lobby";
/**
 * Where a seat waits, outside the flow, while its person reads that their partner is an AI.
 * No study can use it as a stage's key: keys are checked against the flow, and this isn't in it.
 */
export const TOLD_KEY = "told";
const button = z.string().min(1, "can't be empty").max(40, "is too long").default("Continue");

const startSchema = z.enum(["together", "first"], "must be together or first").default("first");
const wholeSeconds = z.int("must be a whole number of seconds").positive("must be more than 0");

const stageOptions = [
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
    /** Answers kept for the partner, to be shown at a later held stage. */
    holds: z.array(holdSchema).optional(),
  }),
  z.strictObject({
    key: key("its key"),
    step: z.literal("activity"),
    channel: z.string("is missing"),
    /** How long it runs. With none, it stays open. */
    seconds: wholeSeconds.nullable().default(null),
    /** `together` waits until every seat in the world has arrived. `first` starts at once. */
    start: startSchema,
    // The rest are set only when a rounds stage is written out as activities.
    /** Which round this is. Round 0 is the practice, if there is one; `of` is how many others. */
    round: z
      .strictObject({
        number: z.int().nonnegative(),
        practice: z.boolean(),
        of: z.int().positive(),
      })
      .optional(),
    /** One of the study's tasks, shown beside the chat. */
    task: z.string().optional(),
    /** The task's set for this round, when the round has one whatever the cell. */
    map: z.string().optional(),
    /** The round's script, when it has one whatever the cell: a practice's. */
    script: z.string().optional(),
    /** The role that can end the round early. */
    finish: z.string().optional(),
  }),
  z.strictObject({
    key: key("its key"),
    step: z.literal("link"),
    blocks,
    button,
    url: z.string("is missing"),
  }),
  z.strictObject({ key: key("its key"), step: z.literal("end"), blocks }),
  z.strictObject({
    key: key("its key"),
    step: z.literal("lobby"),
    /** How long someone waits to be matched before they're let go, as `no-partner`. */
    waitSeconds: z
      .int("must be a whole number of seconds")
      .min(10, "must be at least 10")
      .max(3600, "must be at most 3600")
      .default(DEFAULT_WAIT_SECONDS),
    /** The study's own words, shown while waiting. Empty for the built-in ones. */
    blocks: z.array(blockSchema).default([]),
    /** `agent`: when the wait runs out, an AI takes the other seats instead of ending it. */
    fallback: z.literal("agent", "can only be agent").optional(),
    /** Which of the study's agents, for the fallback. */
    agent: z.string().optional(),
  }),
  z.strictObject({
    key: key("its key"),
    step: z.literal("score"),
    /** The round it scores. Set when a rounds stage is written out, never by hand. */
    round: z.int().positive().optional(),
  }),
  /** Where what a partner left for this person is shown: their held answers, or `empty`. */
  z.strictObject({
    key: key("its key"),
    step: z.literal("held"),
    title: z.string("is missing").min(1, "can't be empty"),
    /** The line shown when nothing was held. */
    empty: z.string("is missing").min(1, "can't be empty"),
  }),
  /**
   * A page that tells people about a channel: the `telling` of the state its next round is in,
   * for the world's cell, or with `announce` that state's `announcement`.
   */
  z.strictObject({
    key: key("its key"),
    step: z.literal("telling"),
    /** A channel with states. */
    channel: z.string("is missing"),
    announce: z.boolean().default(false),
    button,
  }),
  /**
   * One choice question about a channel, whose right answer depends on the state its next round
   * is in. A person has `tries` goes at it, and is then shown the answer.
   */
  z.strictObject({
    key: key("its key"),
    step: z.literal("check"),
    /** A channel with states. */
    channel: z.string("is missing"),
    text: z.string("is missing").min(1, "can't be empty"),
    options: z
      .array(z.strictObject({ key: key("its key"), text: z.string().min(1) }), "is missing")
      .min(2, "needs at least two"),
    /**
     * The right option's key for the states the check asks about, at least one. A seat whose next
     * round is in a state left out passes the check without seeing it.
     */
    answers: z.record(z.string(), z.string(), "is missing"),
    tries: z
      .int("must be a whole number")
      .min(1, "must be at least 1")
      .max(5, "must be at most 5")
      .default(2),
  }),
  /**
   * A page that offers to withdraw everything the person wrote, with a button to keep it and one
   * to withdraw, which asks `confirm` first. Either way they go on, with the same ending and code.
   */
  z.strictObject({
    key: key("its key"),
    step: z.literal("withdraw"),
    blocks,
    keep: z.string().min(1, "can't be empty").max(40, "is too long").default("Keep my answers"),
    withdraw: z
      .string()
      .min(1, "can't be empty")
      .max(40, "is too long")
      .default("Withdraw my answers"),
    confirm: z
      .string()
      .min(1, "can't be empty")
      .max(300, "is too long")
      .default("Withdraw everything you wrote? This can't be undone."),
  }),
] as const;

const stageSchema = z.discriminatedUnion(
  "step",
  stageOptions,
  "must be one of: page, questions, lobby, activity, link, end, score, telling, check, held, withdraw",
);
export type Stage = z.infer<typeof stageSchema>;

/**
 * Rounds of a task, as a researcher writes them. It never reaches a frozen version: parsing
 * writes it out as activities `<key>-0` (the practice) to `<key>-<count>`, with `before` and
 * `after` stages between them. See `rounds.ts`.
 */
const roundsSchema = z.strictObject({
  key: key("its key"),
  step: z.literal("rounds"),
  channel: z.string("is missing"),
  /** How long each round runs. */
  seconds: wholeSeconds,
  start: startSchema,
  /** One of the study's tasks. A round without one is a chat that ends by its timer. */
  task: z.string().optional(),
  /**
   * The script of every main round, unless the cell's level names one for that round. Its name
   * can have `{factor}` and `{language}` in it, filled from the cell.
   */
  script: z.string().optional(),
  /** A practice round, round 0, on this set of the task, or with this script. */
  practice: z
    .strictObject({ map: z.string().optional(), script: z.string().optional() })
    .optional(),
  /** How many rounds, after the practice. */
  count: z.int("must be a whole number").positive("must be more than 0"),
  /** The role that can end a round early. */
  finish: z.string().optional(),
  /** Stages before some rounds, by round number. Their keys are kept as they are. */
  before: z.record(z.string(), z.array(stageSchema)).default({}),
  /** Stages after every main round. Their keys get the round's number: `score` is `score-1`. */
  after: z.array(stageSchema).default([]),
});
export type RoundsStage = z.infer<typeof roundsSchema>;

const flowStageSchema = z.discriminatedUnion(
  "step",
  [...stageOptions, roundsSchema],
  "must be one of: page, questions, lobby, activity, link, end, score, telling, check, held, withdraw, rounds",
);
/** A stage as it's written in a study file, before rounds are written out. */
export type FlowStage = z.infer<typeof flowStageSchema>;

/**
 * The ways a session can end.
 * - `finished`: reached the flow's end stage.
 * - `declined`: pressed a page's decline button.
 * - `no-partner`: waited in the lobby for the whole limit, and nobody came.
 * - `partner-left`: someone else in their world left or dropped out, and the study's rule ended it.
 * - `left`: pressed Leave the study.
 * - `dropped`: went away and didn't come back within the grace period.
 */
export const ENDINGS = [
  "finished",
  "declined",
  "no-partner",
  "partner-left",
  "left",
  "dropped",
] as const;
export type Ending = (typeof ENDINGS)[number];

/** A panel's return link: https, or http to this computer for tests, with `{id}` its only placeholder. */
const returnLinkSchema = z
  .string({
    error: (issue) => (issue.input === undefined ? "is missing" : "must be an https address"),
  })
  .refine((link) => {
    if (!URL.canParse(link)) return false;
    const { protocol, hostname } = new URL(link);
    return protocol === "https:" || (protocol === "http:" && LOCAL_HOSTS.includes(hostname));
  }, "must be an https address")
  .refine(
    (link) => (link.match(/\{[^}]*\}/g) ?? []).every((found) => found === "{id}"),
    "the only placeholder is {id}",
  );
const LOCAL_HOSTS = ["localhost", "127.0.0.1"];

/**
 * Where a study's people come from, and how they're sent back when they're done: to Prolific with
 * a completion code, or (ADR 40) to a panel's return link for the way their part ended.
 */
const recruitSchema = z.discriminatedUnion(
  "from",
  [
    z.strictObject({
      from: z.literal("prolific"),
      /** `each`: a completion code for every ending. `one`: a single code, for people who finish. */
      codes: z.enum(["each", "one"], "must be each or one").default("each"),
    }),
    z.strictObject({
      from: z.literal("link"),
      /**
       * A return link for each ending that has one. Finishing must have one. `satisfies` keeps
       * the list the same as `ENDINGS`.
       */
      links: z.strictObject({
        finished: returnLinkSchema,
        declined: returnLinkSchema.optional(),
        "no-partner": returnLinkSchema.optional(),
        "partner-left": returnLinkSchema.optional(),
        left: returnLinkSchema.optional(),
        dropped: returnLinkSchema.optional(),
      } satisfies Record<Ending, z.ZodType>),
    }),
  ],
  { error: (issue) => (issue.code === "invalid_union" ? "must be prolific or link" : undefined) },
);
export type Recruit = z.infer<typeof recruitSchema>;

/** A model the study calls, pinned: changing it is a new version of the study. */
const modelSchema = z.strictObject({
  provider: z.enum(["anthropic", "openai"], "must be anthropic or openai"),
  model: z.string("is missing").min(1, "can't be empty"),
  effort: z.enum(["low", "medium", "high"], "must be low, medium or high").optional(),
  maxTokens: z
    .int("must be a whole number")
    .min(50, "must be at least 50")
    .max(8000, "must be at most 8000")
    .default(1000),
  /** False turns thinking off, for the models that allow it. */
  thinking: z.boolean().optional(),
  /** Where an OpenAI-style server is. */
  baseUrl: z.url("must be a web address").optional(),
});
export type StudyModel = z.infer<typeof modelSchema>;

/**
 * The Anthropic models this platform has a price for. A study can name only these, so that its
 * spending limit counts every call. The price table in `packages/models` covers each.
 */
export const PRICED_ANTHROPIC_MODELS = [
  "claude-haiku-5-5",
  "claude-sonnet-5-5",
  "claude-sonnet-5",
  "claude-opus-5-5",
] as const;

/** The only model whose thinking this platform lets a study turn off. */
const CAN_STOP_THINKING = ["claude-haiku-5-5"];

/** Suggested replies, offered to a seat when a message is delivered to it. */
const suggestionsSchema = z.strictObject({
  kind: z.literal("suggested-replies"),
  /** What a channel's states call it by. A mediator on a channel with states needs one. */
  key: key("its key").optional(),
  channel: z.string("is missing"),
  /** One of the study's models. Without one, suggestions come only from the list. */
  model: z.string().optional(),
  /** Ready-made replies: the fallback when the model is late or fails, or the only source. */
  list: z.array(z.string().min(1).max(200)).default([]),
  count: z.int().min(1, "must be at least 1").max(5, "must be at most 5").default(3),
  /** How long the model has, in milliseconds, before the list is used instead. */
  budgetMs: z
    .int()
    .min(500, "must be at least 500")
    .max(10_000, "must be at most 10000")
    .default(3000),
});
export type SuggestionsMediator = z.infer<typeof suggestionsSchema>;

/** A small whole number. Checked by refining, so a wrong one is named, not lost in the union. */
const upToFive = z
  .number("must be a whole number from 0 to 5")
  .min(0, "can't be negative")
  .max(5, "must be at most 5")
  .refine(Number.isInteger, "must be a whole number");

/**
 * One test a spell-check's correction has to pass before anyone sees it. The model proposes a
 * correction, and these decide, in code (`packages/mediators`).
 * - `same-words-same-order`: as many words as were typed, lined up one to one.
 * - `letters-only`: each changed word changes only its small letters. Its punctuation, digits and
 *   capitals stay as they were.
 * - `max-edits`: each changed word is at most this many letters from what was typed, case counted.
 * - `protect: landmarks`: no changed word, typed or corrected, is within `distance` of a landmark
 *   on the round's maps, or of a word in one, ignoring case.
 */
export const spellCheckSchema = z.union(
  [
    z.literal("same-words-same-order"),
    z.literal("letters-only"),
    z.strictObject({ "max-edits": upToFive }),
    z.strictObject({ protect: z.literal("landmarks"), distance: upToFive }),
  ],
  "must be one of: same-words-same-order, letters-only, { max-edits }, { protect: landmarks, distance }",
);
export type SpellCheck = z.infer<typeof spellCheckSchema>;

/** A spell-check: a model proposes a correction to each message, and code checks decide. */
const spellCheckMediatorSchema = z.strictObject({
  kind: z.literal("spell-check"),
  /** What a channel's states call it by, and what its record is filed under. */
  key: key("its key"),
  channel: z.string("is missing"),
  /** One of the study's models. */
  model: z.string("is missing"),
  checks: z.array(spellCheckSchema, "is missing").min(1, "needs at least one"),
});
export type SpellCheckMediator = z.infer<typeof spellCheckMediatorSchema>;

/** A word-list filter, run on what was typed. */
const filterSchema = z.strictObject({
  kind: z.literal("filter"),
  key: key("its key"),
  channel: z.string("is missing"),
  /** Words and phrases, matched whole and ignoring case. Read from a file, one a line. */
  list: z
    .array(z.string().min(1, "can't be empty"), "is missing")
    .min(1, "needs at least one word or phrase"),
  /**
   * `flag`: deliver it, and list it on the monitor with what it matched. `withhold`: deliver it
   * only to its sender, who isn't told.
   */
  messages: z.enum(["flag", "withhold"], "must be flag or withhold"),
  /** The same, for the notes people write for their partners. With none, they aren't filtered. */
  notes: z.enum(["flag", "withhold"], "must be flag or withhold").optional(),
});
export type FilterMediator = z.infer<typeof filterSchema>;

const mediatorSchema = z.discriminatedUnion(
  "kind",
  [suggestionsSchema, spellCheckMediatorSchema, filterSchema],
  "must be one of: suggested-replies, spell-check, filter",
);
export type Mediator = z.infer<typeof mediatorSchema>;

/** One way a channel can be: what people are told about it, and what runs on it. */
const channelStateSchema = z.strictObject({
  /** Shown on every message written in this state, to seats with message labels on. */
  label: z.string("is missing").min(1, "can't be empty").max(80, "is too long"),
  /** What people are told about the channel in this state. Read from a page file. */
  telling: blocks,
  /** What people are told when the channel changes to this state. Read from a page file. */
  announcement: z.array(blockSchema).optional(),
  /** The mediators people are told run, by key. One that doesn't run is deception. */
  claims: z.array(key("a claim")).default([]),
  /** The mediators that do run, by key. */
  mediators: z.array(z.string()).default([]),
});
export type ChannelState = z.infer<typeof channelStateSchema>;

/** An AI that can sit in a seat. */
const agentSchema = z.strictObject({
  model: z.string("is missing"),
  /** Who it is and what it knows, in the study's own words. Read from a file in the folder. */
  persona: z.string("is missing").min(1, "can't be empty"),
});
export type StudyAgent = z.infer<typeof agentSchema>;

/** One line of the study's own words, shown to a participant. */
const noticeText = z
  .string()
  .trim()
  .min(1, "can't be empty")
  .max(300, "must be at most 300 characters");

/** What people are told when a dropout or a report moves them, unless the study says otherwise. */
export const DEFAULT_PARTNER_LEFT_NOTICE = interfaceTexts.partnerLeft;
export const DEFAULT_CHAT_ENDED_NOTICE = interfaceTexts.chatEnded;
export const DEFAULT_REPORT_CONFIRM = interfaceTexts.reportConfirm;

/** A language, as a BCP 47 tag: en, hi, or hi-Latn for Hindi in Latin letters (Hinglish). */
const languageTag = z
  .string("is missing")
  .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, "must be a language tag, such as en, hi or hi-Latn");

/** What happens when someone's connection is lost while others are waiting on them. */
const dropoutSchema = z
  .strictObject({
    /** How long they have to come back. */
    graceSeconds: z
      .int("must be a whole number of seconds")
      .min(5, "must be at least 5")
      .max(600, "must be at most 600")
      .default(60),
    /**
     * How long someone can be away from a stage outside a chat before they're ended as
     * `dropped`. With none, they can be away as long as they like.
     */
    awaySeconds: z
      .int("must be a whole number of seconds")
      .min(60, "must be at least 60")
      .max(3600, "must be at most 3600")
      .optional(),
    /**
     * For the others: `end` their session as `partner-left`, let them `continue` alone, or move
     * them on to a stage, `{ goTo }`, which comes after every activity.
     */
    others: z
      .union(
        [
          z.enum(["end", "continue"]),
          z.strictObject({
            goTo: z.string("is missing").min(1, "can't be empty"),
            /** The line the partner who stays is shown there. */
            notice: noticeText.optional(),
          }),
        ],
        "must be end, continue or { goTo: a stage's key }",
      )
      .default("end"),
  })
  .default({ graceSeconds: 60, others: "end" });

const endingPage = z.strictObject({ blocks }).optional();

/** What a member can see or do. Each is on or off for a seat. */
export const FEATURE_KEYS = [
  "typingIndicator",
  "onlineStatus",
  "timer",
  "messageLabels",
  "suggestions",
  "readMarks",
  "reactions",
  "replies",
  "forward",
] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];

const switches = z
  .strictObject({
    typingIndicator: z.boolean().optional(),
    onlineStatus: z.boolean().optional(),
    timer: z.boolean().optional(),
    messageLabels: z.boolean().optional(),
    /** Suggested replies, from the study's suggestion mediator. Off in the Plain template. */
    suggestions: z.boolean().optional(),
    /** Ticks on your own messages: sent, delivered, and read when the round's script says. */
    readMarks: z.boolean().optional(),
    /** Reacting to a message with an emoji, and seeing others' reactions. */
    reactions: z.boolean().optional(),
    /** Replying to a message, with it quoted above your own. */
    replies: z.boolean().optional(),
    /** Forwarding a message to the study's made-up chats. Nothing is sent anywhere. */
    forward: z.boolean().optional(),
  })
  .default({});

/** Features for one seat, by its key. */
const seatSwitches = z.record(z.string(), z.strictObject({ features: switches })).default({});

/** One value of a factor, and what it changes for the worlds that get it. */
const levelSchema = z.strictObject({
  key: key("its key"),
  /** For every seat in the world. */
  features: switches,
  /** For one seat, by its key. */
  seats: seatSwitches,
  /**
   * The questions stages a world in this cell has to have answered to count, when the study
   * replaces worlds that don't. A later factor's level wins, as maps do.
   */
  complete: z.array(z.string("is missing")).optional(),
  /** The language the app and its words are in, for worlds in this cell (ADR 32). */
  language: languageTag.optional(),
  /** What changes in some rounds, by round number. Round "0" is the practice. */
  rounds: z
    .record(
      z.string(),
      z.strictObject({
        map: z.string().optional(),
        /**
         * The round's script, by name. `{factor}` and `{language}` are filled from the cell, so
         * one level can pick a script that also depends on another factor's level.
         */
        script: z.string().optional(),
        /** The state of the round's channel. */
        state: z.string().optional(),
        /** Features for that round, for everyone and then for one seat. */
        features: switches,
        seats: seatSwitches,
      }),
    )
    .default({}),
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

/** The looks a study can have (ADR 38). */
export const TEMPLATES = ["plain", "messenger"] as const;
export type Template = (typeof TEMPLATES)[number];
export const THEMES = ["light", "dark", "device"] as const;
export type Theme = (typeof THEMES)[number];

const filesSchema = z.strictObject({
  name: key("the name"),
  title: z.string("is missing").min(1, "can't be empty"),
  platform: z
    .strictObject({
      /** How the chat looks, and which features are on unless the study says (ADR 38). */
      template: z.enum(TEMPLATES, `must be one of: ${TEMPLATES.join(", ")}`).default("plain"),
      /**
       * Light or dark, or the device's setting. Left out, it's light, so what people see doesn't
       * vary by device; and a version frozen before themes reads back as it was.
       */
      theme: z.enum(THEMES, `must be one of: ${THEMES.join(", ")}`).optional(),
      /** The one colour a study chooses. */
      accent: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, "must be a colour like #1F5FBF")
        .default(DEFAULT_ACCENT),
      features: switches,
      /**
       * What tapping a card does in the Messenger look: opens its article page, or says links
       * don't open in this study (Messenger template design §8, the pilots' fallback). Left out,
       * an article; and a version frozen before this reads back as it was.
       */
      links: z.enum(["article", "notice"], "must be article or notice").optional(),
    })
    .default({ template: "plain", accent: DEFAULT_ACCENT, features: {} }),
  seats: z
    .array(
      z.strictObject({
        /** The seat's fixed name in the study's files. Roles, which can move, come with rounds. */
        key: key("its key"),
        // Study files written before step 3 said `role`.
        role: z.never("`role` is now `key`").optional(),
        /** One of the study's agents, for a seat an AI always fills. */
        agent: z.string().optional(),
        /**
         * A seat that only ever posts its round's script, filled when the world is made. Its
         * members are presented as people, so the study needs a debrief.
         */
        scripted: z.literal(true, "can only be true").optional(),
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
        /**
         * What the channel can be like, by key. The cell gives each round one. A channel with
         * states takes its label from them.
         */
        states: z.record(key("its key"), channelStateSchema).default({}),
      }),
      "is missing",
    )
    .min(1, "needs at least one"),
  delay: delaySchema.default({ kind: "none" }),
  /**
   * The language the app's own words are in, unless a cell sets another (ADR 32). English when
   * left out. Left out rather than given a default, so a version frozen before it reads the same.
   */
  language: languageTag.optional(),
  /**
   * The study's own words for the app's texts, by language and then by key. A key left out keeps
   * the English. Read from `texts/<language>.yaml`, or written here.
   */
  texts: z
    .record(
      languageTag,
      z.record(
        z.string(),
        z
          .string("must be text")
          .min(1, "can't be empty")
          .max(600, "must be at most 600 characters"),
      ),
    )
    .optional(),
  /**
   * The study's images, by key (ADR 33). Written as `key: media/file.png`; the loader reads the
   * file, and the version keeps its type, size and checksum. The bytes are stored beside the
   * version when it's imported, so a version's images can't change under it.
   */
  media: z
    .record(
      key("its key"),
      z.strictObject({
        file: z.string("is missing"),
        type: z.enum(IMAGE_TYPES, `must be one of: ${IMAGE_TYPES.join(", ")}`),
        sha256: z.string().regex(/^[0-9a-f]{64}$/, "must be a SHA-256 checksum"),
        bytes: z.int().positive(),
      }),
    )
    .optional(),
  /** Each round's group chat, by name: its members, and what they post when (step 7a). */
  scripts: z.record(key("its key"), scriptSchema).optional(),
  /** Link cards a message can be, by key: a title, a short line, a made-up site and a picture. */
  cards: z
    .record(
      key("its key"),
      z.strictObject({
        title: z
          .string("is missing")
          .min(1, "can't be empty")
          .max(200, "must be at most 200 characters"),
        line: z.string().max(300).default(""),
        site: z
          .string("is missing")
          .min(1, "can't be empty")
          .max(100, "must be at most 100 characters"),
        /** One of the study's images, by key. */
        image: z.string().optional(),
        /**
         * The page the card opens in the Messenger look, by language: a made-up article with its
         * headline, outlet, date, picture and words (Messenger template design §8).
         */
        article: z
          .record(
            z.string(),
            z.strictObject({
              headline: z
                .string("is missing")
                .min(1, "can't be empty")
                .max(300, "must be at most 300 characters"),
              outlet: z
                .string("is missing")
                .min(1, "can't be empty")
                .max(100, "must be at most 100 characters"),
              date: z.string().max(60).default(""),
              /** One of the study's images, by key. */
              image: z.string().optional(),
              body: z.array(blockSchema).max(200),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
  /**
   * The study's other chats, all made up: on the chat list under a round's group, and to forward
   * a message to (Messenger template design §8). Nothing is ever sent to them.
   */
  chats: z
    .array(
      z.strictObject({
        key: key("its key"),
        name: z
          .string("is missing")
          .min(1, "can't be empty")
          .max(60, "must be at most 60 characters"),
        /** The chat's last line, under its name. */
        last: z.string().max(200).default(""),
        /** When that was, as the list shows it: "6:12 pm", "Yesterday". */
        time: z.string().max(20).optional(),
        /** One of the study's images. Without one, the app draws the name's initials. */
        avatar: z.string().optional(),
      }),
    )
    .max(20, "can have at most 20 chats")
    .optional(),
  /** A message never arrives before an earlier one from the same sender. */
  keepOrder: z.boolean().default(true),
  /** The roles seats take in turn, one place on each round. Empty for a study without rounds. */
  roles: z.array(key("a role")).default([]),
  /** What people do beside the chat in a round, by key. */
  tasks: z
    .record(
      key("its key"),
      z.strictObject({
        kind: z.literal("map", "must be map, the only kind so far"),
        /** Each set holds the giver's and the follower's view of one map. */
        sets: z.record(key("its key"), mapSetSchema),
      }),
    )
    .default({}),
  flow: z.array(flowStageSchema).min(1, "needs at least one stage").optional(),
  design: designSchema.optional(),
  recruit: recruitSchema.optional(),
  /** What someone is shown when their session ends some way other than finishing. */
  endings: z
    .strictObject({
      declined: endingPage,
      "no-partner": endingPage,
      "partner-left": endingPage,
      left: endingPage,
      dropped: endingPage,
    })
    .optional(),
  dropout: dropoutSchema,
  /** Where a report from the chat moves both people to. Without it a report is only recorded. */
  reports: z
    .strictObject({
      goTo: z.string("is missing").min(1, "can't be empty"),
      /** The line both people are shown after a report. It never says who reported. */
      notice: noticeText.optional(),
      /** What the confirmation says under its title, "Report your partner?". */
      confirm: noticeText.max(600, "must be at most 600 characters").optional(),
    })
    .optional(),
  /**
   * A world that ends before every seat has answered the `complete` stages is replaced. A level
   * can name its own stages; these are the study's, for a cell that doesn't.
   */
  replace: z.strictObject({ complete: z.array(z.string("is missing")) }).optional(),
  models: z.record(key("its key"), modelSchema).default({}),
  spending: z
    .strictObject({
      limitUsd: z.number("must be a number").positive("must be more than 0").max(10_000),
    })
    .optional(),
  /**
   * Bonuses paid from the money split people make. Each source is a `split` question in cents,
   * asked in a questions stage in a rounds stage's `after`; its `rows` say which row is owed to
   * the person whose split it is (`writer`) and which to their partner (`other`).
   */
  bonuses: z
    .strictObject({
      /** Across all the study's launches, in dollars, including Prolific's fees. */
      limitUsd: z
        .number("must be a number")
        .positive("must be more than 0")
        .max(10_000, "must be at most 10000"),
      from: z
        .array(
          z.strictObject({
            question: z.string("is missing").min(1, "can't be empty"),
            stage: z.string("is missing").min(1, "can't be empty"),
            rows: z.record(key("a row"), z.enum(["writer", "other"], "must be writer or other")),
          }),
          "is missing",
        )
        .min(1, "needs at least one"),
    })
    .optional(),
  mediators: z.array(mediatorSchema).default([]),
  agents: z.record(key("its key"), agentSchema).default({}),
  /** What people are told. */
  tellings: z
    .strictObject({
      /** Whether someone is told their partner is an AI. Hiding it is deception. */
      partnerIsAgent: z.enum(["shown", "hidden"], "must be shown or hidden").default("shown"),
      /** The page stage that explains each deception. Needed when a state claims what doesn't run. */
      debrief: z.string().optional(),
    })
    .default({ partnerIsAgent: "shown" }),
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
  if (question.kind === "number" && question.min >= question.max) {
    problem(path, "the lowest number has to be under the highest");
  }
  if (question.kind === "choice") {
    for (const used of twice(question.options.map((option) => option.key))) {
      problem([...path, "options"], `the key "${used}" is used twice`);
    }
  }
  if (question.kind === "split") {
    for (const used of twice(question.rows.map((row) => row.key))) {
      problem(path, `the key "${used}" is used twice`);
    }
    if (question.total % question.step !== 0) {
      problem(path, "the total has to be a multiple of the step");
    }
  }
}

const OUTCOME_TEXT =
  "outcome text (reached, missed) can only be used after the score in a rounds stage's `after`";

/**
 * Outcome text needs a round's result, so it goes only in a questions stage that comes after the
 * `score` stage in a rounds stage's `after`. Checked on the study as it's written: a stage in
 * `before`, or one outside the rounds, is easy to name there. A frozen version has no rounds
 * stage left, so its flow is walked instead: a score stage allows it until the next activity.
 */
function checkOutcomeText(study: Written, problem: Problem): void {
  const outcomes = (stage: FlowStage, path: (string | number)[], allowed: boolean) => {
    if (stage.step !== "questions") return;
    stage.questions.forEach((question, at) => {
      if (typeof question.text === "object" && !allowed) {
        problem([...path, "questions", at, "text"], OUTCOME_TEXT);
      }
    });
  };
  let scored = false;
  study.flow.forEach((stage, at) => {
    if (stage.step === "rounds") {
      scored = false;
      for (const [round, before] of Object.entries(stage.before)) {
        before.forEach((inner, index) => {
          outcomes(inner, ["flow", at, "before", round, index], false);
        });
      }
      let seen = false;
      stage.after.forEach((inner, index) => {
        outcomes(inner, ["flow", at, "after", index], seen);
        if (inner.step === "score") seen = true;
      });
    } else {
      outcomes(stage, ["flow", at], scored);
      if (stage.step === "score") scored = true;
      if (stage.step === "activity") scored = false;
    }
  });
}

/** What a questions stage's holds get wrong, with the held stages that come after it. */
function checkHolds(
  stage: Extract<Stage, { step: "questions" }>,
  later: Stage[],
  path: (string | number)[],
  problem: Problem,
): void {
  stage.holds?.forEach((hold, at) => {
    const where = [...path, "holds", at];
    const question = stage.questions.find((candidate) => candidate.key === hold.question);
    if (!question) {
      problem(
        [...where, "question"],
        `there is no question called "${hold.question}" in this stage`,
      );
    } else if (question.kind !== "text" && question.kind !== "choice") {
      problem([...where, "question"], "only a text or a choice question can be held");
    } else if (question.kind === "choice" && hold.when === undefined) {
      problem(
        [...where, "when"],
        "a hold on a choice question must say which options it applies to, or the partner learns nothing from it",
      );
    } else if (hold.when !== undefined) {
      if (question.kind !== "choice") {
        problem([...where, "when"], "only a choice question can say when");
      } else {
        hold.when.forEach((option, index) => {
          if (!question.options.some((candidate) => candidate.key === option)) {
            problem(
              [...where, "when", index],
              `the question "${question.key}" has no option called "${option}"`,
            );
          }
        });
      }
    }
    if (!later.some((candidate) => candidate.step === "held" && candidate.key === hold.until)) {
      problem([...where, "until"], `there is no later held stage called "${hold.until}"`);
    }
  });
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

/** Where a dropout or a report sends people: after every activity, and somewhere they can finish. */
function checkGoTo(flow: Stage[], target: string, path: (string | number)[], problem: Problem) {
  const at = flow.findIndex((stage) => stage.key === target);
  const stage = flow[at];
  if (!stage) {
    problem(path, `there's no stage called "${target}"`);
  } else if (stage.step !== "questions" && stage.step !== "page" && stage.step !== "end") {
    problem(path, "has to name a questions, page or end stage");
  } else if (at < flow.findLastIndex((other) => other.step === "activity")) {
    problem(path, "has to come after every activity");
  }
}

function checkEnding(study: Written, flow: Stage[], problem: Problem): void {
  if (typeof study.dropout.others === "object") {
    checkGoTo(flow, study.dropout.others.goTo, ["dropout", "others", "goTo"], problem);
  }
  if (study.reports) {
    checkGoTo(flow, study.reports.goTo, ["reports", "goTo"], problem);
    if (!flow.some((stage) => stage.step === "activity")) {
      problem(["reports"], "needs an activity in the flow, for a report to come from");
    }
  }
  const isQuestions = (name: string) =>
    flow.some((stage) => stage.step === "questions" && stage.key === name);
  study.replace?.complete.forEach((name, at) => {
    if (!isQuestions(name)) {
      problem(["replace", "complete", at], `"${name}" isn't a questions stage`);
    }
  });
  study.design?.factors.forEach((factor, factorAt) => {
    factor.levels.forEach((level, levelAt) => {
      if (!level.complete) return;
      const path = ["design", "factors", factorAt, "levels", levelAt, "complete"];
      if (!study.replace) problem(path, "needs replace on the study");
      level.complete.forEach((name, at) => {
        if (!isQuestions(name)) problem([...path, at], `"${name}" isn't a questions stage`);
      });
    });
  });
}

function endingsIn(flow: Stage[]): Ending[] {
  const found: Ending[] = [];
  if (flow.some((stage) => stage.step === "end")) found.push("finished");
  if (flow.some((stage) => stage.step === "page" && stage.decline)) found.push("declined");
  // Whatever the flow, anyone can wait for nobody, lose a partner, leave, or drop out.
  return [...found, "no-partner", "partner-left", "left", "dropped"];
}

type Written = z.infer<typeof filesSchema> & { flow: FlowStage[] };

/**
 * Checks the money split each bonus is paid from. A study as it's written names the stage in a
 * rounds stage's `after`. A frozen version has no rounds stage left, so the stage is looked for by
 * its keys in the written-out flow: it was checked when it was written.
 */
function checkBonuses(study: Written, flow: Stage[], problem: Problem) {
  const bonuses = study.bonuses;
  if (!bonuses) return;
  if (study.recruit?.from !== "prolific") {
    problem(["bonuses"], "are paid through Prolific, so the study needs recruit from prolific");
  }
  const rounds = study.flow.filter((stage): stage is RoundsStage => stage.step === "rounds");
  bonuses.from.forEach((source, at) => {
    const path = ["bonuses", "from", at];
    const stages =
      rounds.length > 0
        ? rounds.flatMap((round) => round.after.filter((stage) => stage.key === source.stage))
        : flow.filter((stage) => new RegExp(`^${source.stage}-[1-9]\\d*$`).test(stage.key));
    const questioned = stages.flatMap((stage) => (stage.step === "questions" ? [stage] : []));
    if (stages.length === 0 || questioned.length !== stages.length) {
      problem(
        [...path, "stage"],
        `"${source.stage}" isn't a questions stage in a rounds stage's \`after\``,
      );
      return;
    }
    for (const stage of questioned) {
      const question = stage.questions.find((candidate) => candidate.key === source.question);
      if (question?.kind !== "split" || question.unit !== "cents") {
        problem(
          [...path, "question"],
          `"${source.question}" isn't a split in cents in the stage "${source.stage}"`,
        );
        continue;
      }
      const named = Object.keys(source.rows);
      const missing = question.rows.map((row) => row.key).filter((row) => !named.includes(row));
      const extra = named.filter(
        (row) => !question.rows.some((candidate) => candidate.key === row),
      );
      if (missing.length > 0 || extra.length > 0) {
        problem(
          [...path, "rows"],
          `has to name every row of the split, once: ${missing.length > 0 ? `missing ${missing.join(", ")}` : ""}${missing.length > 0 && extra.length > 0 ? "; " : ""}${extra.length > 0 ? `not rows of it: ${extra.join(", ")}` : ""}`,
        );
      }
    }
    const roles = Object.values(source.rows);
    if (roles.filter((role) => role === "writer").length !== 1) {
      problem([...path, "rows"], "needs exactly one writer row");
    }
    if (roles.includes("other") && study.seats.length > 2) {
      problem(
        [...path, "rows"],
        "can't use other in a study with more than two seats: whose share it is isn't worked out yet",
      );
    }
  });
}

function checkModels(study: Written, placed: PlacedStage[], problem: Problem) {
  const modelNames = Object.keys(study.models);
  const agentNames = Object.keys(study.agents);
  const usesModels =
    study.mediators.some((mediator) => "model" in mediator && mediator.model) ||
    agentNames.length > 0;
  if (usesModels && !study.spending) {
    problem(["spending", "limitUsd"], "a study that calls a model needs a spending limit");
  }
  for (const [name, model] of Object.entries(study.models)) {
    if (model.provider === "openai" && !model.baseUrl) {
      problem(["models", name, "baseUrl"], "an OpenAI-style model needs the address of its server");
    }
    if (
      model.provider === "anthropic" &&
      !(PRICED_ANTHROPIC_MODELS as readonly string[]).includes(model.model)
    ) {
      problem(
        ["models", name, "model"],
        `${model.model} has no price here, so the spending limit couldn't count it. Use one of: ${PRICED_ANTHROPIC_MODELS.join(", ")}`,
      );
    }
    if (model.thinking === false && !CAN_STOP_THINKING.includes(model.model)) {
      problem(
        ["models", name, "thinking"],
        `only ${CAN_STOP_THINKING.join(", ")} can have its thinking turned off`,
      );
    }
  }
  study.mediators.forEach((mediator, at) => {
    const path = ["mediators", at];
    if ("model" in mediator && mediator.model && !modelNames.includes(mediator.model)) {
      problem([...path, "model"], `there's no model called "${mediator.model}"`);
    }
    if (!study.channels.some((channel) => channel.key === mediator.channel)) {
      problem([...path, "channel"], `there's no channel called "${mediator.channel}"`);
    }
    if (mediator.kind === "suggested-replies" && !mediator.model && mediator.list.length === 0) {
      problem(path, "suggestions need a model, a list, or both");
    }
  });
  for (const [name, agent] of Object.entries(study.agents)) {
    if (!modelNames.includes(agent.model)) {
      problem(["agents", name, "model"], `there's no model called "${agent.model}"`);
    }
  }
  study.seats.forEach((seat, at) => {
    if (seat.agent && !agentNames.includes(seat.agent)) {
      problem(["seats", at, "agent"], `there's no agent called "${seat.agent}"`);
    }
    const levelsGive = (study.design?.factors ?? []).some((factor) =>
      factor.levels.some((level) => level.seats[seat.key]?.features.suggestions === true),
    );
    if (seat.agent && (seat.features.suggestions === true || levelsGive)) {
      problem(["seats", at], "an AI seat can't be given suggestions");
    }
  });
  if (study.seats.length > 0 && study.seats.every((seat) => seat.agent)) {
    problem(["seats"], "at least one seat has to be for a person");
  }
  for (const { stage, path } of placed) {
    if (stage.step !== "lobby") continue;
    if (stage.fallback === "agent" && !stage.agent) {
      problem([...path, "agent"], "a lobby that falls back to an agent has to say which agent");
    } else if (stage.agent && !agentNames.includes(stage.agent)) {
      problem([...path, "agent"], `there's no agent called "${stage.agent}"`);
    }
  }
}

type Activity = Extract<Stage, { step: "activity" }>;

/** The shortest delay a study with a spell-check can give a message. */
export const MIN_SPELL_CHECK_DELAY_MS = 1000;

/** What spell-checks and filters get wrong, beyond their models and channels. */
function checkMediators(study: Written, placed: PlacedStage[], problem: Problem): void {
  // Suggestion lists could share a key before there were other kinds, and a version frozen
  // then still loads. A key is refused twice only when a spell-check or a filter has it.
  const keys = study.mediators.flatMap((mediator) => (mediator.key ? [mediator.key] : []));
  const newKinds = study.mediators.flatMap((mediator) =>
    mediator.kind === "suggested-replies" ? [] : [mediator.key],
  );
  for (const used of twice(keys).filter((key) => newKinds.includes(key))) {
    problem(["mediators"], `the key "${used}" is used twice`);
  }

  study.mediators.forEach((mediator, at) => {
    if (mediator.kind !== "spell-check") return;
    // A correction has to be ready before the partner's copy is due, so every message needs a
    // wait long enough for a model's answer.
    const { delay } = study;
    const shortest =
      delay.kind === "fixed"
        ? delay.ms
        : delay.kind === "by-length"
          ? Math.min(delay.baseMs, delay.capMs)
          : 0;
    if (shortest < MIN_SPELL_CHECK_DELAY_MS) {
      problem(
        ["mediators", at],
        `a spell-check needs a delay of at least ${MIN_SPELL_CHECK_DELAY_MS} ms, so it has time to run`,
      );
    }
    // The landmarks are the round's maps', so every activity on the channel needs a map.
    const onChannel = placed.filter(
      ({ stage }) => stage.step === "activity" && stage.channel === mediator.channel,
    );
    const allMaps = onChannel.every(
      ({ stage }) =>
        stage.step === "activity" &&
        stage.round !== undefined &&
        stage.task !== undefined &&
        study.tasks[stage.task]?.kind === "map",
    );
    mediator.checks.forEach((check, checkAt) => {
      if (typeof check === "object" && "protect" in check && !allMaps) {
        problem(
          ["mediators", at, "checks", checkAt],
          `protecting landmarks needs every activity on the channel "${mediator.channel}" to be a round of a map task`,
        );
      }
    });
  });
}

/** What rounds, roles and tasks get wrong, as written and once written out. */
function checkRounds(study: Written, placed: PlacedStage[], problem: Problem): void {
  for (const used of twice(study.roles)) problem(["roles"], `the key "${used}" is used twice`);
  if (study.roles.length > 0 && study.roles.length !== study.seats.length) {
    problem(["roles"], `needs one key for each seat (${study.seats.length})`);
  }

  const written = study.flow.filter((stage) => stage.step === "rounds");
  // A level gives a map to a round by its number, which would be ambiguous with two.
  if (written.length > 1) problem(["flow"], "can have only one rounds stage");
  study.flow.forEach((stage, at) => {
    if (stage.step !== "rounds") return;
    for (const round of Object.keys(stage.before)) {
      const number = Number(round);
      if (String(number) !== round || number < 1 || number > stage.count) {
        problem(
          ["flow", at, "before", round],
          `there's no round ${round}: the rounds go from 1 to ${stage.count}`,
        );
      }
    }
  });

  const activities = placed.filter(
    (placed): placed is { stage: Activity; path: PlacedStage["path"] } =>
      placed.stage.step === "activity",
  );
  for (const { stage, path } of activities) {
    const task = stage.task === undefined ? undefined : study.tasks[stage.task];
    if (stage.task !== undefined && !task) {
      problem([...path, "task"], `there's no task called "${stage.task}"`);
    }
    if (task && stage.map !== undefined && !task.sets[stage.map]) {
      // A practice round's map is the only one a rounds stage gives itself.
      const where = stage.round?.practice ? [...path, "practice", "map"] : [...path, "map"];
      problem(where, `the task "${stage.task}" has no set called "${stage.map}"`);
    }
    if (task && stage.round?.practice && stage.map === undefined) {
      problem([...path, "practice", "map"], "a practice round of a task needs its map");
    }
    // The server lets only this role draw, so without it nobody could.
    if (task?.kind === "map" && stage.finish === undefined) {
      problem(
        [...path, "finish"],
        "a map task needs `finish`: the role that draws and can finish the round",
      );
    }
    if (stage.finish !== undefined && !study.roles.includes(stage.finish)) {
      problem([...path, "finish"], `there's no role called "${stage.finish}"`);
    }
  }

  // Without both, scoring a round on the map would quietly give nothing.
  for (const [taskKey, task] of Object.entries(study.tasks)) {
    for (const [setKey, set] of Object.entries(task.sets)) {
      for (const field of ["finish", "route"] as const) {
        if (set.giver[field] === undefined) {
          problem(
            ["tasks", taskKey, "sets", setKey, "giver", field],
            "is missing: the follower's drawing is scored against it",
          );
        }
      }
    }
  }

  // A map set's views are named for these two roles, so a seat with any other role gets no map.
  const usesMap = activities.some(
    ({ stage }) => stage.task !== undefined && study.tasks[stage.task]?.kind === "map",
  );
  const mapRoles = ["giver", "follower"];
  if (
    usesMap &&
    !(study.roles.length === 2 && mapRoles.every((role) => study.roles.includes(role)))
  ) {
    problem(
      ["roles"],
      'a study with a map task needs the roles "giver" and "follower", which its maps are drawn for',
    );
  }

  const factors = study.design?.factors ?? [];
  const main = activities.filter(({ stage }) => stage.round && !stage.round.practice);
  for (const { stage, path } of main) {
    if (stage.task === undefined || stage.map !== undefined) continue;
    const round = String(stage.round?.number);
    // Every cell needs a map for the round. Asking one factor to give it everywhere is simpler
    // than working through every cell, and is how a study is written in practice.
    const given = factors.some(
      (factor) =>
        factor.levels.length > 0 &&
        factor.levels.every((level) => level.rounds[round]?.map !== undefined),
    );
    if (!given) problem(path, `round ${round} has no map: give it one in every level of a factor`);
  }

  const count = Math.max(0, ...main.map(({ stage }) => stage.round?.of ?? 0));
  // Round 0, the practice, is one of the rounds a level can change only when there is one.
  const rounds = activities.filter(({ stage }) => stage.round);
  const first = rounds.some(({ stage }) => stage.round?.practice) ? 0 : 1;
  factors.forEach((factor, factorAt) => {
    factor.levels.forEach((level, levelAt) => {
      for (const [round, given] of Object.entries(level.rounds)) {
        const path = ["design", "factors", factorAt, "levels", levelAt, "rounds", round];
        const activity = rounds.find(({ stage }) => String(stage.round?.number) === round);
        if (!activity) {
          problem(
            path,
            count === 0
              ? "the flow has no rounds"
              : `there's no round ${round}: the rounds go from ${first} to ${count}`,
          );
          continue;
        }
        const { task, channel } = activity.stage;
        const sets = task === undefined ? undefined : study.tasks[task]?.sets;
        if (sets && given.map !== undefined && !sets[given.map]) {
          problem([...path, "map"], `the task "${task}" has no set called "${given.map}"`);
        }
        const states = study.channels.find((candidate) => candidate.key === channel)?.states;
        if (given.state !== undefined && !states?.[given.state]) {
          problem(
            [...path, "state"],
            `the channel "${channel}" has no state called "${given.state}"`,
          );
        }
        for (const seat of Object.keys(given.seats)) {
          if (!study.seats.some((known) => known.key === seat)) {
            problem([...path, "seats", seat], `there's no seat called "${seat}"`);
          }
        }
      }
    });
  });

  // Looked for in the written-out flow, so that a frozen version is checked the same way.
  if (activities.some(({ stage }) => stage.round)) {
    study.seats.forEach((seat, at) => {
      if (seat.agent)
        problem(["seats", at, "agent"], "a study with rounds can't have an AI seat yet");
    });
    for (const { stage, path } of placed) {
      if (stage.step === "lobby" && stage.fallback === "agent") {
        problem([...path, "fallback"], "a study with rounds can't fall back to an AI yet");
      }
    }
  }
}

/** What channel states, and the tellings and checks about them, get wrong. */
function checkChannels(study: Written, placed: PlacedStage[], problem: Problem): void {
  const hasStates = (channel: { states: object } | undefined) =>
    channel !== undefined && Object.keys(channel.states).length > 0;

  study.channels.forEach((channel, at) => {
    if (!hasStates(channel)) return;
    if (channel.label !== null) {
      problem(
        ["channels", at, "label"],
        "a channel with states gets its labels from them, so it can't have one of its own",
      );
    }
    for (const [name, state] of Object.entries(channel.states)) {
      state.mediators.forEach((mediator, mediatorAt) => {
        const found = study.mediators.some(
          (candidate) => candidate.key === mediator && candidate.channel === channel.key,
        );
        if (!found) {
          problem(
            ["channels", at, "states", name, "mediators", mediatorAt],
            `there's no mediator called "${mediator}" on the channel "${channel.key}"`,
          );
        }
      });
    }
  });
  study.mediators.forEach((mediator, at) => {
    const channel = study.channels.find((candidate) => candidate.key === mediator.channel);
    if (hasStates(channel) && mediator.key === undefined) {
      problem(
        ["mediators", at, "key"],
        "a mediator on a channel with states needs a key, which the states name it by",
      );
    }
  });

  const factors = study.design?.factors ?? [];
  placed.forEach(({ stage, path }, index) => {
    if (stage.step === "activity") {
      const channel = study.channels.find((candidate) => candidate.key === stage.channel);
      if (!hasStates(channel)) return;
      if (!stage.round) {
        problem(path, "a channel with states can only be used in rounds");
        return;
      }
      // As with maps: every cell has a state for the round exactly when some factor gives it
      // one in every level.
      const round = String(stage.round.number);
      const given = factors.some(
        (factor) =>
          factor.levels.length > 0 &&
          factor.levels.every((level) => level.rounds[round]?.state !== undefined),
      );
      if (!given) {
        problem(path, `round ${round} has no state: give it one in every level of a factor`);
      }
      return;
    }
    if (stage.step !== "telling" && stage.step !== "check") return;

    const channel = study.channels.find((candidate) => candidate.key === stage.channel);
    if (!channel) {
      problem([...path, "channel"], `there's no channel called "${stage.channel}"`);
      return;
    }
    if (!hasStates(channel)) {
      problem([...path, "channel"], `the channel "${stage.channel}" has no states to tell about`);
      return;
    }
    // What it says is the state of the next round on its channel, so there has to be one.
    const ahead = placed
      .slice(index + 1)
      .some((later) => later.stage.step === "activity" && later.stage.channel === channel.key);
    if (!ahead) {
      problem(path, `there's no activity on the channel "${channel.key}" after this stage`);
    }

    if (stage.step === "telling" && stage.announce) {
      for (const [name, state] of Object.entries(channel.states)) {
        if (!state.announcement) {
          problem([...path, "announce"], `the state "${name}" has no announcement`);
        }
      }
    }
    if (stage.step === "check") {
      for (const used of twice(stage.options.map((option) => option.key))) {
        problem([...path, "options"], `the key "${used}" is used twice`);
      }
      if (Object.keys(stage.answers).length === 0) {
        problem([...path, "answers"], "needs an answer for at least one state");
      }
      for (const [name, answer] of Object.entries(stage.answers)) {
        if (!channel.states[name]) {
          problem(
            [...path, "answers", name],
            `the channel "${channel.key}" has no state called "${name}"`,
          );
        } else if (!stage.options.some((option) => option.key === answer)) {
          problem([...path, "answers", name], `"${answer}" isn't one of the options`);
        }
      }
    }
  });

  // Telling people something runs that doesn't is deception, and has to be explained after.
  const { debrief } = study.tellings;
  if (debrief === undefined) {
    if (unbackedClaims(study.channels).length > 0) {
      problem(
        ["tellings", "debrief"],
        "people are told something runs that doesn't, so name the page stage after the last activity that explains it",
      );
    }
  } else {
    const at = placed.findIndex(({ stage }) => stage.key === debrief);
    const lastActivity = placed.findLastIndex(({ stage }) => stage.step === "activity");
    if (at < 0 || placed[at]?.stage.step !== "page" || at < lastActivity) {
      problem(["tellings", "debrief"], "has to name a page stage after the last activity");
    }
  }
}

/** The study's own words name the app's texts, in languages it shows, with the English slots. */
function checkTexts(study: Written, flow: Stage[], problem: Problem): void {
  const shown = new Set(languagesOf(study));
  for (const [language, words] of Object.entries(study.texts ?? {})) {
    if (!shown.has(language)) {
      problem(
        ["texts", language],
        `no cell is in ${language}, so these words would never be shown`,
      );
    }
    for (const [key, text] of Object.entries(words)) {
      const english = (interfaceTexts as Record<string, string>)[key];
      if (english === undefined) {
        problem(["texts", language, key], `the app has no text called "${key}"`);
        continue;
      }
      const slots = new Set(slotsOf(english));
      for (const slot of slotsOf(text)) {
        if (!slots.has(slot)) {
          problem(["texts", language, key], `has {${slot}}, and the English has no such slot`);
        }
      }
    }
  }
  // A cell is given when the world is made, so a stage before the lobby has none.
  const lobby = flow.findIndex((stage) => stage.step === "lobby");
  const before = lobby > 0 ? flow[0] : undefined;
  if (!before) return;
  study.design?.factors.forEach((factor, factorAt) => {
    factor.levels.forEach((level, levelAt) => {
      const own = study.language ?? "en";
      if (level.language === undefined || level.language === own) return;
      problem(
        ["design", "factors", factorAt, "levels", levelAt, "language"],
        `${before.key} comes before the lobby, when there's no cell yet, so it would be in ${own}`,
      );
    });
  });
}

/** The mistakes that span more than one field. */
function check(study: Written, problem: Problem): void {
  if (twice(study.seats.map((seat) => seat.key)).length > 0) {
    problem(["seats"], "has a key used twice");
  }
  if (twice(study.channels.map((channel) => channel.key)).length > 0) {
    problem(["channels"], "has a key used twice");
  }
  if (study.design) checkDesign(study.design, study.seats, problem);
  // The flow with its rounds written out, each stage with its place in the file.
  const placed = placeStages(study.flow);
  const flow = placed.map(({ stage }) => stage);
  checkModels(study, placed, problem);
  checkBonuses(study, flow, problem);
  checkEnding(study, flow, problem);

  for (const used of twice(flow.map((stage) => stage.key))) {
    problem(["flow"], `the key "${used}" is used twice`);
  }

  const channels = new Set(
    flow.flatMap((stage) => (stage.step === "activity" ? [stage.channel] : [])),
  );
  if (channels.size > 1) {
    // The app keeps one conversation on screen, so activities follow on from each other in it.
    problem(["flow"], "activities have to share one channel for now");
  }

  const reachable = endingsIn(flow);
  if (study.recruit && !reachable.includes("finished")) {
    problem(
      ["recruit"],
      study.recruit.from === "link"
        ? "the flow needs an end stage, which is where people are sent back to the panel"
        : "the flow needs an end stage, which is where a completion code is given",
    );
  }
  if (study.recruit?.from === "link") {
    for (const ending of Object.keys(study.recruit.links) as Ending[]) {
      // With no end stage, that's the problem, said above, not the link for finishing.
      if (!reachable.includes(ending) && ending !== "finished") {
        problem(["recruit", "links", ending], "this study can't end this way");
      }
    }
  }
  if (study.endings?.declined && !reachable.includes("declined")) {
    problem(["endings", "declined"], "no page has a decline button, so nobody can end this way");
  }

  // Withdrawing overwrites what was written, so it's offered once, when there's nothing more to write.
  const withdraws = placed.filter(({ stage }) => stage.step === "withdraw");
  if (withdraws.length > 1) problem(["flow"], "can have only one withdraw stage");
  // After the lobby too: only someone with a seat is ever on one.
  const lastActivity = flow.findLastIndex((stage) => stage.step === "activity");
  const theLobby = flow.findIndex((stage) => stage.step === "lobby");
  for (const { stage, path } of withdraws) {
    if (flow.indexOf(stage) < Math.max(lastActivity, theLobby)) {
      problem(path, "a withdraw stage has to come after the lobby and the last activity");
    }
  }

  const lobbies = flow.filter((stage) => stage.step === "lobby");
  if (lobbies.length > 1) problem(["flow"], "can have only one lobby");
  // With no lobby stage, people are matched at the door, before the first stage.
  const lobbyAt = lobbies[0] ? flow.indexOf(lobbies[0]) : -1;
  const roundCount = Math.max(
    0,
    ...flow.map((stage) => (stage.step === "activity" ? (stage.round?.of ?? 0) : 0)),
  );

  placed.forEach(({ stage, path }, index) => {
    const last = index === flow.length - 1;
    if (stage.step === "end" && !last) problem(path, "an end stage has to be the last one");
    if (index < lobbyAt && stage.step === "activity") {
      problem(path, "an activity has to come after the lobby, since it needs a partner");
    }
    if (index < lobbyAt && stage.step === "link") {
      problem(path, "a link has to come after the lobby, since it carries the seat's id");
    }
    if (index < lobbyAt && stage.step === "telling") {
      problem(
        path,
        "a telling has to come after the lobby, since what it says depends on the world",
      );
    }
    if (index < lobbyAt && stage.step === "check") {
      problem(path, "a check has to come after the lobby, since its answer depends on the world");
    }
    if (stage.key === TOLD_KEY) {
      problem(path, `the key "${TOLD_KEY}" is kept for the page that says a partner is an AI`);
    }
    if (lobbies.length === 0 && stage.key === LOBBY_KEY) {
      problem(
        path,
        `the key "${LOBBY_KEY}" is kept for the lobby. Give this stage another key, or make it the lobby`,
      );
    }
    if (last && stage.step === "lobby") {
      problem(path, "a lobby can't be the last stage: there has to be something to be matched for");
    } else if (last && stage.step !== "end" && stage.step !== "activity") {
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
    if (stage.step === "score" && stage.round === undefined) {
      problem(path, "a score stage goes in a rounds stage's `after`");
    }
    if (stage.step === "score" && stage.round !== undefined && stage.round > roundCount) {
      problem(
        [...path, "round"],
        roundCount === 0
          ? `there's no round ${stage.round} to score: the flow has no rounds`
          : `there's no round ${stage.round} to score: the rounds go from 1 to ${roundCount}`,
      );
    }
    if (stage.step === "questions") {
      for (const used of twice(stage.questions.map((question) => question.key))) {
        problem([...path, "questions"], `the key "${used}" is used twice`);
      }
      stage.questions.forEach((question, at) => {
        checkQuestion(question, [...path, "questions", at], problem);
      });
      checkHolds(stage, flow.slice(index + 1), path, problem);
    }
  });
  checkOutcomeText(study, problem);
  checkTexts(study, flow, problem);
  checkScripts(study, placed, problem);
  for (const [name, card] of Object.entries(study.cards ?? {})) {
    if (card.image !== undefined && !study.media?.[card.image]) {
      problem(["cards", name, "image"], `there's no image called "${card.image}" in media`);
    }
    for (const [language, page] of Object.entries(card.article ?? {})) {
      if (page.image !== undefined && !study.media?.[page.image]) {
        problem(
          ["cards", name, "article", language, "image"],
          `there's no image called "${page.image}" in media`,
        );
      }
    }
    // In the Messenger look a card opens its article, in the language of whoever taps it.
    if (
      study.platform.template === "messenger" &&
      (study.platform.links ?? "article") === "article"
    ) {
      for (const language of languagesOf(study)) {
        if (!card.article?.[language]) {
          problem(
            ["cards", name, "article"],
            `needs an article in ${language}, since a card opens one (platform.links)`,
          );
        }
      }
    }
  }
  checkRounds(study, placed, problem);
  checkChannels(study, placed, problem);
  checkMediators(study, placed, problem);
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
    // Checked as the researcher wrote it, so a problem's place in the flow is the one in the file.
    // A stage written out from a rounds stage is checked once for each round, so a mistake in it
    // is reported once.
    const reported = new Set<string>();
    check(study, (path, message) => {
      const said = `${path.join(".")}: ${message}`;
      if (reported.has(said)) return;
      reported.add(said);
      context.addIssue({ code: "custom", path, message });
    });
  })
  .transform((study) => {
    // A rounds stage is written out as the stages it stands for. A frozen version has none left.
    const flow = expandRounds(study.flow);
    return {
      ...study,
      // Every study has a lobby. One that doesn't say where is matched at the door.
      flow: flow.some((stage) => stage.step === "lobby")
        ? flow
        : [
            {
              key: LOBBY_KEY,
              step: "lobby" as const,
              waitSeconds: DEFAULT_WAIT_SECONDS,
              blocks: [],
            },
            ...flow,
          ],
    };
  });

export type StudyDefinition = z.infer<typeof definitionSchema>;

/** The ways a session of this study can end. */
export function endingsOf(study: StudyDefinition): Ending[] {
  return endingsIn(study.flow);
}

type Lobby = Extract<Stage, { step: "lobby" }>;

/** The study's lobby, and where it is in the flow. Every checked study has exactly one. */
export function lobbyOf(study: StudyDefinition): { index: number; stage: Lobby } {
  const index = study.flow.findIndex((stage) => stage.step === "lobby");
  const stage = study.flow[index];
  if (stage?.step !== "lobby") throw new Error(`The study ${study.name} has no lobby.`);
  return { index, stage };
}

/** The stages done alone, before there's a partner: everything before the lobby. */
export function soloStages(study: StudyDefinition): Stage[] {
  return study.flow.slice(0, lobbyOf(study).index);
}

/**
 * The stages that count as steps, for "Step 4 of 6". The lobby isn't one: it's a wait, not
 * something to finish.
 */
export function countedStages(study: StudyDefinition): Stage[] {
  return study.flow.filter((stage) => stage.step !== "lobby");
}

/**
 * Things a study may do that its researchers should know they're doing. `study validate` shows
 * them, and they don't stop it being imported.
 */
export function warningsOf(study: StudyDefinition): string[] {
  const found: string[] = [];
  for (const [name, model] of Object.entries(study.models)) {
    if (model.provider === "openai") {
      found.push(
        `models.${name} is an OpenAI-style model. Its calls are recorded, but its cost isn't known, so the spending limit doesn't count it.`,
      );
    }
  }
  for (const [at, stage] of study.flow.entries()) {
    if (stage.step === "lobby" && stage.fallback === "agent" && stage.blocks.length === 0) {
      found.push(
        `flow.${at}: this lobby hands people to an AI when nobody comes, and has no page. The app says nothing about what happens at the limit, so say it on the lobby's page.`,
      );
    }
  }
  return [...found, ...deceptionOf(study)];
}

/** One question whose answers decide who is owed what, and where it is asked. */
export interface BonusSource {
  /** The keys of the stages it's asked in: `judge-1` to `judge-4`. Main rounds only. */
  stageKeys: string[];
  question: string;
  rows: Record<string, "writer" | "other">;
}

/** The splits a study's bonuses are paid from, with the written-out stages each is asked in. */
export function bonusSources(study: Pick<StudyDefinition, "bonuses" | "flow">): BonusSource[] {
  return (study.bonuses?.from ?? []).map((source) => ({
    // A round's number is at least 1: the practice round has no `after` stages.
    stageKeys: study.flow
      .filter(
        (stage) =>
          stage.step === "questions" && new RegExp(`^${source.stage}-[1-9]\\d*$`).test(stage.key),
      )
      .map((stage) => stage.key),
    question: source.question,
    rows: source.rows,
  }));
}
