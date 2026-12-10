import { mapViewSchema, strokeSchema } from "@eutropia/tasks";
import { z } from "zod";
import { MESSAGE_KINDS, shownContentSchema } from "./content.ts";
import { interfaceTexts, type TextKey } from "./interface-texts.ts";
import { blockSchema, ENDINGS, questionSchema } from "./study.ts";

/** The app says it's still there this often. */
export const PING_EVERY_MS = 10_000;
/** A connection that has said nothing for this long is treated as gone, by either end. */
export const SILENT_AFTER_MS = 25_000;
export const MAX_MESSAGE_LENGTH = 100_000;
export const MAX_REPORT_LENGTH = 2000;
/** The most rows a split answer can have. */
export const MAX_SPLIT_ROWS = 20;

/** What a seat can see or do. The server enforces each one; this is so the app can match. */
export const featuresSchema = z.object({
  typingIndicator: z.boolean(),
  onlineStatus: z.boolean(),
  timer: z.boolean(),
  messageLabels: z.boolean(),
  suggestions: z.boolean(),
  // Each is false from a server that predates it.
  readMarks: z.boolean().default(false),
  reactions: z.boolean().default(false),
  replies: z.boolean().default(false),
  forward: z.boolean().default(false),
});
export type Features = z.infer<typeof featuresSchema>;

/** The six reactions the person can choose from, in the action menu's order (ADR 39). */
export const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;
export type Reaction = (typeof REACTIONS)[number];

/**
 * What an app sends the server. Schemas are strict: there's no field for the app's own clock,
 * because nothing recorded or compared ever comes from it.
 */
export const clientMessageSchema = z.discriminatedUnion("type", [
  /** First on every connection. `after` is the last numbered item this app has, or 0. */
  z.strictObject({
    type: z.literal("hello"),
    session: z.string().min(1).max(200),
    after: z.int().nonnegative(),
  }),
  z.strictObject({
    type: z.literal("send"),
    channel: z.string().min(1).max(200),
    /** Made by the app, so sending again after a lost connection isn't recorded twice. */
    clientId: z.string().min(1).max(200),
    text: z
      .string()
      .max(MAX_MESSAGE_LENGTH)
      // Nothing but spaces isn't a message, and Postgres can't store a NUL character.
      .refine((text) => text.trim().length > 0 && !text.includes("\u0000")),
    /** The suggested reply this message began as, if it began as one. */
    suggestion: z.strictObject({ id: z.uuid(), index: z.int().min(0).max(9) }).optional(),
    /** The stage the app was showing, so the message is kept with the round it was sent in. */
    stage: z.string().min(1).max(200).optional(),
    /** The earlier message this one quotes, with replies on. */
    replyTo: z.uuid().optional(),
  }),
  z.strictObject({
    type: z.literal("typing"),
    channel: z.string().min(1).max(200),
    on: z.boolean(),
  }),
  z.strictObject({ type: z.literal("ping") }),
  /** Leaves a page, or a link the app has come back from. `stage` is the one the app is showing. */
  z.strictObject({ type: z.literal("continue"), stage: z.string().min(1).max(200) }),
  /** The answers to a stage of questions, by question key. */
  z.strictObject({
    type: z.literal("answers"),
    stage: z.string().min(1).max(200),
    values: z
      .record(
        z.string().max(200),
        z.union([
          z.string().max(MAX_MESSAGE_LENGTH),
          z.number(),
          // A split: a whole number for each row, and nothing nested.
          z
            .record(z.string().max(200), z.int())
            .refine((rows) => Object.keys(rows).length <= MAX_SPLIT_ROWS),
        ]),
      )
      .refine((values) => Object.keys(values).length <= 200),
  }),
  /**
   * An answer to a check: the key of the option chosen. `try` is the number of the try it
   * answers, counting from 1, so a second press of the same one is never a second try.
   */
  z.strictObject({
    type: z.literal("check"),
    stage: z.string().min(1).max(200),
    option: z.string().min(1).max(200),
    try: z.int().positive(),
  }),
  /** The second button on a page that has one: the person chooses not to go on. */
  z.strictObject({ type: z.literal("decline"), stage: z.string().min(1).max(200) }),
  /**
   * The withdraw button on a withdraw page: everything this person wrote is to be overwritten.
   * It can't be undone, so the app asks first.
   */
  z.strictObject({ type: z.literal("withdraw"), stage: z.string().min(1).max(200) }),
  /** Leave the study, from anywhere. It can't be undone, so the app asks first. */
  z.strictObject({ type: z.literal("leave") }),
  /**
   * A problem, in the person's own words. The words can be left out: "Report your partner" is one
   * press, and the box under it is optional. The app still asks for them on "Report a problem".
   */
  z.strictObject({
    type: z.literal("report"),
    clientId: z.string().min(1).max(200),
    text: z
      .string()
      .max(MAX_REPORT_LENGTH)
      .refine((text) => !text.includes("\u0000") && text.isWellFormed()),
  }),
  /** An image in the chat was opened full size, or closed again. Recorded, nothing else. */
  z.strictObject({ type: z.literal("image"), messageId: z.uuid(), open: z.boolean() }),
  /** The app has sent someone out to a link. */
  z.strictObject({ type: z.literal("opened"), stage: z.string().min(1).max(200) }),
  /** Someone opened a round's group from the chat list, which starts the round. */
  z.strictObject({ type: z.literal("open-chat"), stage: z.string().min(1).max(200) }),
  /** One of the study's made-up chats was tapped on the chat list. It opens nothing. */
  z.strictObject({
    type: z.literal("chat-tapped"),
    stage: z.string().min(1).max(200),
    chat: z.string().min(1).max(100),
  }),
  /** A call button in a group's header was tapped. Calls aren't available; it's only recorded. */
  z.strictObject({
    type: z.literal("call"),
    stage: z.string().min(1).max(200),
    video: z.boolean(),
  }),
  /** The forward sheet opened, for a message of the person's round, with forwarding on. */
  z.strictObject({
    type: z.literal("forward-opened"),
    stage: z.string().min(1).max(200),
    messageId: z.uuid(),
  }),
  /** The sheet closed without sending. */
  z.strictObject({
    type: z.literal("forward-cancelled"),
    stage: z.string().min(1).max(200),
    messageId: z.uuid(),
  }),
  /** Forwards a message to up to five of the study's made-up chats. Nothing is sent anywhere. */
  z.strictObject({
    type: z.literal("forward"),
    stage: z.string().min(1).max(200),
    messageId: z.uuid(),
    /** The app's id for this forward: sent twice, it's kept once. */
    clientId: z.string().min(1).max(200),
    chats: z.array(z.string().min(1).max(100)).min(1).max(5),
  }),
  /** A card's article page opened. The server times it by its own clock. */
  z.strictObject({
    type: z.literal("article-opened"),
    stage: z.string().min(1).max(200),
    messageId: z.uuid(),
  }),
  /** The article page closed, and how far down it was read, from 0 to 1. */
  z.strictObject({
    type: z.literal("article-closed"),
    stage: z.string().min(1).max(200),
    messageId: z.uuid(),
    furthest: z.number(),
  }),
  /**
   * A reaction to a message in the person's round, with reactions on: one emoji, which replaces
   * the seat's last, or null to take it back.
   */
  z.strictObject({
    type: z.literal("react"),
    stage: z.string().min(1).max(200),
    messageId: z.uuid(),
    emoji: z.enum(REACTIONS).nullable(),
  }),
  /**
   * A quick reply was tapped, during a member's question. Only its key: the server writes the
   * words, from the round's script.
   */
  z.strictObject({
    type: z.literal("quick"),
    stage: z.string().min(1).max(200),
    key: z.string().min(1).max(40),
  }),
  /** Ends a round early. Only the role the study names can; the app asks first. */
  z.strictObject({ type: z.literal("finish"), stage: z.string().min(1).max(200) }),
  /** One stroke of a drawing in a round: a line, or undo, or clear. */
  z.strictObject({
    type: z.literal("stroke"),
    stage: z.string().min(1).max(200),
    /** Made by the app, so sending again after a lost connection isn't stored twice. */
    clientId: z.string().min(1).max(200),
    stroke: strokeSchema,
  }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

/** One numbered thing a seat is sent. Only deliveries for now; stage changes come later. */
export const itemSchema = z.object({
  seq: z.int().positive(),
  kind: z.literal("delivery"),
  delivery: z.object({
    messageId: z.string(),
    /** Set only on the sender's own copy, so their app can match it to what they typed. */
    clientId: z.string().nullable(),
    fromSeat: z.string(),
    channelKey: z.string(),
    /** The stage it was sent in. Each round is a stage, so this says which round's chat it's in. */
    stage: z.string().nullable(),
    text: z.string(),
    label: z.string().nullable(),
    sentAt: z.string(),
    deliverAt: z.string(),
    /** What the message is (ADR 33). Its `text` is the caption for an image, and a card's line. */
    kind: z.enum(MESSAGE_KINDS).default("text"),
    /** An image's address, a card's words, and the marks, as this seat was shown them. */
    content: shownContentSchema.nullable().default(null),
    /**
     * On the sender's own copy, with read ticks on: when it reaches the others, for two ticks,
     * and when they read it, or null for never. Null where there are no ticks.
     */
    ticks: z
      .object({ deliveredAt: z.string().nullable(), readAt: z.string().nullable() })
      .nullable()
      .default(null),
    /** The earlier message it quotes, as this seat was shown it, or null. */
    replyTo: z
      .object({
        messageId: z.string(),
        fromSeat: z.string(),
        /** The quoted message's words; a card's title, for a card with none. */
        text: z.string(),
        /** What the quoted message is: a picture with no words shows as one. */
        kind: z.enum(MESSAGE_KINDS).default("text"),
      })
      .nullable()
      .default(null),
  }),
});
export type Item = z.infer<typeof itemSchema>;

/** Where a stage is among the study's stages, for "Step 4 of 6". */
const place = { key: z.string(), step: z.int().positive(), of: z.int().positive() };

/**
 * A question as the app is sent it: the study's question with its wording settled, since the
 * server has chosen between the two wordings of a question that has them.
 */
export const shownQuestionSchema = questionSchema.and(z.object({ text: z.string() }));
export type ShownQuestion = z.infer<typeof shownQuestionSchema>;

const memberSchema = z.object({ name: z.string(), avatarUrl: z.string().nullable() });

/** A scripted round's group as the app shows it (step 7a). */
export const groupSchema = memberSchema.extend({
  cast: z.record(z.string(), memberSchema),
  /** Date chips and system lines drawn above the members' lines, from the script. */
  before: z.array(z.object({ kind: z.enum(["date", "system"]), text: z.string() })).default([]),
});
export type Group = z.infer<typeof groupSchema>;

/** What a seat's app should be showing. The app draws this and decides nothing itself. */
export const flowViewSchema = z.discriminatedUnion("kind", [
  z.object({
    ...place,
    kind: z.literal("page"),
    blocks: z.array(blockSchema),
    button: z.string(),
    /** The words on a second button that ends the session, or null if the page has none. */
    decline: z.string().nullable(),
  }),
  /** A page that offers to withdraw what this person wrote. `confirm` is asked before withdrawing. */
  z.object({
    ...place,
    kind: z.literal("withdraw"),
    blocks: z.array(blockSchema),
    keep: z.string(),
    withdraw: z.string(),
    confirm: z.string(),
  }),
  z.object({
    ...place,
    kind: z.literal("questions"),
    title: z.string(),
    questions: z.array(shownQuestionSchema),
  }),
  /**
   * What the partner held back for this seat, shown where the study puts a `held` stage. `text` is
   * a note's words, or null for a request.
   */
  z.object({
    ...place,
    kind: z.literal("held"),
    title: z.string(),
    empty: z.string(),
    items: z.array(
      z.object({ round: z.int().nullable(), label: z.string(), text: z.string().nullable() }),
    ),
  }),
  /**
   * Waiting to be matched. `since` is when the wait began, and after `waitSeconds` of it the
   * person is let go. `blocks` are the study's own words, or empty for the app's.
   * `endsAtLimit` is whether the study ends at the limit. When it doesn't, and an AI partner
   * takes over, the app says nothing of its own about it: that's the research team's to word.
   */
  z.object({
    ...place,
    kind: z.literal("lobby"),
    since: z.string(),
    waitSeconds: z.int().positive(),
    blocks: z.array(blockSchema),
    endsAtLimit: z.boolean(),
  }),
  /**
   * Before a chat with an AI: the person is told their partner is one, and starts when they're
   * ready. Leaving is in the frame, as on every screen.
   */
  z.object({
    ...place,
    kind: z.literal("told"),
    what: z.literal("partner-is-agent"),
    /** `seat`: the study gives that seat to an AI. `fallback`: nobody else was ready in time. */
    why: z.enum(["seat", "fallback"]),
  }),
  /** At an activity that starts when everyone has arrived, and not everyone has. */
  z.object({ ...place, kind: z.literal("waiting") }),
  /**
   * A round with a script, before it's opened: the chat list, with the round's group on it.
   * Opening the group starts the round, its timer and its script.
   */
  z.object({
    ...place,
    kind: z.literal("chats"),
    group: z.object({
      name: z.string(),
      avatarUrl: z.string().nullable(),
      preview: z.string(),
      unread: z.int().positive().default(1),
    }),
    /** The study's other chats, made up, under the group. Tapping one opens nothing. */
    others: z
      .array(
        z.object({
          key: z.string(),
          name: z.string(),
          avatarUrl: z.string().nullable(),
          last: z.string(),
          time: z.string().nullable(),
        }),
      )
      .default([]),
  }),
  z.object({
    ...place,
    kind: z.literal("activity"),
    channel: z.string(),
    /** When it ends. Null if it has no end, or this seat isn't shown the timer. */
    endsAt: z.string().nullable(),
    /** Which round this is, if it's one. Round 0 is the practice; `of` is how many others. */
    round: z.object({ number: z.int(), practice: z.boolean(), of: z.int() }).nullable(),
    /** What this seat can see or do in this round. */
    features: featuresSchema,
    /** The role this seat holds in the round, or null outside rounds. */
    role: z.string().nullable(),
    /**
     * The round's group, in a round with a script: its name and picture, and each scripted
     * member's, by seat. Null in any other activity.
     */
    group: groupSchema.nullable().default(null),
    /** The study's made-up chats, to forward to, in a round with a script. */
    chats: z
      .array(
        z.object({
          key: z.string(),
          name: z.string(),
          avatarUrl: z.string().nullable(),
          last: z.string(),
        }),
      )
      .default([]),
    /** What tapping a card does in this round: opens its article, or says links don't open. */
    links: z.enum(["article", "notice"]).default("notice"),
    /**
     * Buttons to show beside the text box: while a member's question waits for an answer, its
     * quick replies. Empty at any other time, and once the person has answered.
     */
    quick: z.array(z.object({ key: z.string(), text: z.string() })).default([]),
    /**
     * The task beside the chat: this role's view of the round's map, and whether this seat can
     * draw on it and end the round. Null when there's none.
     */
    task: z
      .object({
        kind: z.literal("map"),
        map: mapViewSchema,
        canDraw: z.boolean(),
        canFinish: z.boolean(),
      })
      .nullable(),
  }),
  /**
   * How a round went: whether the route reached the end, and how far it strayed, as a percent of
   * the map's width (null when nothing was drawn). It's the same for everyone in the world.
   */
  z.object({
    ...place,
    kind: z.literal("score"),
    round: z.int().positive(),
    /**
     * How many rounds there are that aren't practice, for "Round 2 of 4". It isn't called `of`:
     * that's already the number of steps in the study.
     */
    rounds: z.int().positive(),
    reached: z.boolean(),
    deviationPct: z.number().nullable(),
  }),
  /**
   * A question about the channel, with a few tries. `answer` is the right option's key, set
   * only once no tries are left.
   */
  z.object({
    ...place,
    kind: z.literal("check"),
    text: z.string(),
    options: z.array(z.object({ key: z.string(), text: z.string() })),
    /** How many tries the check gives, in all. */
    tries: z.int().positive(),
    triesLeft: z.int().nonnegative(),
    /** The option last tried, and whether it was right, or null before any try. */
    last: z.object({ option: z.string(), correct: z.boolean() }).nullable(),
    answer: z.string().nullable(),
  }),
  z.object({
    ...place,
    kind: z.literal("link"),
    blocks: z.array(blockSchema),
    button: z.string(),
    /** Still holds `{return}`, which the app swaps for the address that brings someone back. */
    url: z.string(),
  }),
  /**
   * The person's part is over. `key`, `step` and `of` are those of the stage they were on when
   * it ended, which is the end stage only if they finished.
   */
  z.object({
    ...place,
    kind: z.literal("end"),
    blocks: z.array(blockSchema),
    ending: z.enum(ENDINGS),
    /**
     * Where they're sent back to the recruiter, for how it ended: with Prolific's code, or to a
     * panel's return link, which has no code (ADR 40).
     */
    completion: z.object({ code: z.string().nullable(), url: z.string() }).nullable(),
    /** True when Prolific has no code for this ending and the person should return the submission. */
    returnSubmission: z.boolean(),
  }),
]);
export type FlowView = z.infer<typeof flowViewSchema>;

/**
 * A seat's place in the flow. It's sent whole whenever it changes and on every connection, so an
 * app that was away needs no history. `version` goes up with each change. `now` is the server's
 * time when it was read, for counting down to `endsAt` without trusting the device's clock.
 */
/**
 * What someone is told about the others in their world. `away`: a connection was lost, and they
 * have until `until` to come back. `gone`: they've left for good. It never says why.
 */
export const partnerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("here") }),
  z.object({ state: z.literal("away"), until: z.string() }),
  z.object({ state: z.literal("gone") }),
]);
export type Partner = z.infer<typeof partnerSchema>;

/** The app's own words, every key of `interfaceTexts`, in the seat's language (ADR 32). */
export const participantTextsSchema = z.object(
  Object.fromEntries(Object.keys(interfaceTexts).map((key) => [key, z.string()])) as Record<
    TextKey,
    z.ZodString
  >,
);
export type ParticipantTexts = z.infer<typeof participantTextsSchema>;

export const flowSchema = z.object({
  version: z.int().nonnegative(),
  now: z.string(),
  view: flowViewSchema,
  partner: partnerSchema.default({ state: "here" }),
  /** Set on the first view after a seat was moved on early, and null otherwise. */
  notice: z.enum(["partner-left", "chat-ended"]).nullable(),
});
export type Flow = z.infer<typeof flowSchema>;

export const serverMessageSchema = z.discriminatedUnion("type", [
  /**
   * The app may start. `now` is the server's time; `seq` is the newest number this seat has.
   * `seat` is null for someone who hasn't been matched yet. It's sent again, whole, when they
   * are: an app takes the newest `ready` as everything it knows.
   */
  z.object({
    type: z.literal("ready"),
    seat: z.string().nullable(),
    seq: z.int().nonnegative(),
    now: z.string(),
    /** What this seat can see or do. The server enforces each one; this is so the app can match. */
    features: featuresSchema,
    /**
     * Every other seat in the world. `name` is what the study says to call them, or null for
     * "Your partner". `online` is null for a seat that isn't shown who's online.
     */
    others: z.array(
      z.object({
        seat: z.string(),
        name: z.string().nullable(),
        online: z.boolean().nullable(),
        /** True for a seat an AI holds, unless the study hides that. */
        agent: z.boolean(),
      }),
    ),
    /** True when a report ends the chat for the pair, so the app can say so before it's pressed. */
    reportEndsChat: z.boolean(),
    /** The app's own words, in the seat's language, with the study's in place of the defaults. */
    texts: participantTextsSchema,
    /** The seat's language, for the page's `lang`, and which way its text runs. */
    language: z.string().default("en"),
    dir: z.enum(["ltr", "rtl"]).default("ltr"),
    flow: flowSchema,
  }),
  flowSchema.extend({ type: z.literal("flow") }),
  z.object({ type: z.literal("accepted"), clientId: z.string(), messageId: z.string() }),
  itemSchema.extend({ type: z.literal("item") }),
  z.object({
    type: z.literal("typing"),
    seat: z.string(),
    channel: z.string(),
    on: z.boolean(),
  }),
  z.object({ type: z.literal("presence"), seat: z.string(), online: z.boolean() }),
  /** A forward was kept: the app shows "Forwarded". */
  z.object({ type: z.literal("forwarded"), messageId: z.string() }),
  /** A message's reactions now, by seat, oldest first. Sent when they change, and on coming back. */
  z.object({
    type: z.literal("reactions"),
    messageId: z.string(),
    by: z.array(z.object({ seat: z.string(), emoji: z.string() })),
  }),
  z.object({ type: z.literal("pong") }),
  /** Replies this seat could send next. The newest set replaces any before it. */
  z.object({ type: z.literal("suggestions"), id: z.string(), items: z.array(z.string()) }),
  /** A reported problem was kept. */
  z.object({ type: z.literal("reported"), clientId: z.string() }),
  /** A stroke was kept, or had been already. */
  z.object({ type: z.literal("saved"), clientId: z.string() }),
  /**
   * Everything this seat has drawn in a round, in order. Sent only to the seat that drew it,
   * when it connects and when it enters a round.
   */
  z.object({ type: z.literal("strokes"), stage: z.string(), items: z.array(strokeSchema) }),
  z.object({
    type: z.literal("error"),
    code: z.enum([
      "bad-message",
      "no-session",
      "too-long",
      "not-sent",
      "bad-answers",
      "closed",
      "failed",
    ]),
    // `failed`: the server couldn't do what was asked, through no fault of the app's. The app
    // says so, and the person can try again.
    /** Set when the error is about one message the app sent, so it can mark that message. */
    clientId: z.string().optional(),
    /** With `bad-answers`: the keys of the questions at fault. */
    questions: z.array(z.string()).optional(),
  }),
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;
