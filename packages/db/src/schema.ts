import {
  ENDINGS,
  type Ending,
  type MessageContent,
  type MessageKind,
  PAYMENT_STATUSES,
  PROBLEM_MAX,
} from "@eutropia/core";
import type { CheckResult } from "@eutropia/mediators";
import type { Point } from "@eutropia/tasks";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => uuid().primaryKey().defaultRandom();
/** The database's clock at the moment the row is written, not the start of the transaction. */
const now = () => timestamp({ withTimezone: true }).notNull().default(sql`clock_timestamp()`);

/** Raw bytes, for a study's images. */
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
});

/** A lab, or any group of researchers who share studies. */
export const teams = pgTable("teams", {
  id: id(),
  name: text().notNull(),
  /** The short name used in commands and addresses. */
  slug: text().notNull().unique(),
  createdAt: now(),
});

/** Someone who signs in to build and run studies. Never a participant. */
export const researchers = pgTable("researchers", {
  id: id(),
  /** Stored lowercase, so signing in doesn't depend on how it was typed. */
  email: text().notNull().unique(),
  name: text().notNull(),
  passwordHash: text().notNull(),
  /** Looks after the whole installation, not one team. Nothing uses it yet. */
  operator: boolean().notNull().default(false),
  createdAt: now(),
});

export const TEAM_ROLES = ["owner", "editor", "viewer"] as const;

export const teamMemberships = pgTable(
  "team_memberships",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id),
    researcherId: uuid()
      .notNull()
      .references(() => researchers.id),
    role: text({ enum: TEAM_ROLES }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.researcherId] }),
    check("team_memberships_role", sql`${t.role} in ('owner', 'editor', 'viewer')`),
  ],
);

/** A researcher signed in on one browser. Only the hash of the cookie's token is kept. */
export const researcherSessions = pgTable(
  "researcher_sessions",
  {
    tokenHash: text().primaryKey(),
    researcherId: uuid()
      .notNull()
      .references(() => researchers.id, { onDelete: "cascade" }),
    createdAt: now(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index("researcher_sessions_researcher").on(t.researcherId)],
);

/** What a researcher builds. Its content lives in frozen versions. */
export const studies = pgTable(
  "studies",
  {
    id: id(),
    /** The team it belongs to. */
    teamId: uuid()
      .notNull()
      .references(() => teams.id),
    name: text().notNull(),
    createdAt: now(),
  },
  // Two teams can each have a study called the same thing.
  (t) => [unique().on(t.teamId, t.name)],
);

/** One frozen copy of a study's files. A world runs exactly one, so it can always be read back. */
export const studyVersions = pgTable(
  "study_versions",
  {
    id: id(),
    studyId: uuid()
      .notNull()
      .references(() => studies.id),
    number: integer().notNull(),
    definition: jsonb().notNull(),
    createdAt: now(),
  },
  (t) => [unique().on(t.studyId, t.number)],
);

/**
 * A version's images (ADR 33), stored with it so they can't change under it. The version's
 * definition keeps each one's checksum, and an import checks the bytes against it.
 */
export const media = pgTable(
  "media",
  {
    id: id(),
    versionId: uuid()
      .notNull()
      .references(() => studyVersions.id),
    key: text().notNull(),
    type: text().notNull(),
    sha256: text().notNull(),
    data: bytea().notNull(),
    createdAt: now(),
  },
  (t) => [unique().on(t.versionId, t.key)],
);

/**
 * One opening of a study to participants. It runs one frozen version, and has one link, which
 * carries its code. A study has at most one open at a time.
 */
export const launches = pgTable(
  "launches",
  {
    id: id(),
    studyId: uuid()
      .notNull()
      .references(() => studies.id),
    versionId: uuid()
      .notNull()
      .references(() => studyVersions.id),
    /** What the study's link carries. Public: it's posted wherever participants are recruited. */
    code: text().notNull().unique(),
    /** With a world's position, this gives the world's cell. */
    seed: integer().notNull(),
    /** The position the next new world takes. Changed only while this row is locked. */
    nextPosition: integer().notNull().default(0),
    /**
     * The completion code for each way a session can end, by the ending's name. Empty for a
     * study that doesn't recruit. A code is told only to someone whose session ended that way.
     */
    codes: jsonb().$type<Partial<Record<Ending, string>>>().notNull().default({}),
    openedBy: text().notNull(),
    openedAt: now(),
    closedAt: timestamp({ withTimezone: true }),
    closedBy: text(),
    /** While set, no bonus is paid for this launch. */
    paymentsPausedAt: timestamp({ withTimezone: true }),
    paymentsPausedBy: text(),
    /**
     * A launch made by `study simulate` for simulated players. It never pays anyone, never calls
     * Prolific, and is left out of the export unless it's named.
     */
    simulated: boolean().notNull().default(false),
  },
  (t) => [uniqueIndex("launches_one_open").on(t.studyId).where(sql`${t.closedAt} is null`)],
);

/**
 * Ids from a recruiter that a team keeps out: of one study, or of all its studies when `studyId`
 * is null. Looked at only when someone new arrives.
 */
export const blockedIds = pgTable(
  "blocked_ids",
  {
    id: id(),
    teamId: uuid()
      .notNull()
      .references(() => teams.id),
    studyId: uuid().references(() => studies.id),
    /** Who gave the id. Only `prolific` so far. */
    source: text().notNull(),
    externalId: text().notNull(),
    note: text(),
    addedAt: now(),
  },
  (t) => [
    unique("blocked_ids_once").on(t.teamId, t.studyId, t.source, t.externalId).nullsNotDistinct(),
    index("blocked_ids_lookup").on(t.source, t.externalId),
  ],
);

/** One running copy of a study: one pair's session, or one copy of a workspace. */
export const worlds = pgTable(
  "worlds",
  {
    id: id(),
    studyVersionId: uuid()
      .notNull()
      .references(() => studyVersions.id),
    /** The launch it was made for. Null for a world made on its own, for testing. */
    launchId: uuid().references(() => launches.id),
    /** Its place in the launch, counting from 0. */
    position: integer(),
    /** Its cell: one level of each factor in the study's design. Written once, never changed. */
    cellKey: text().notNull().default("all"),
    cell: jsonb().$type<Record<string, string>>().notNull().default({}),
    /** For a study with roles: the key of the seat that takes the first role. Drawn at random. */
    firstSeat: text(),
    /** For a world made to replace an incomplete one: that world. */
    replacesWorldId: uuid().references((): AnyPgColumn => worlds.id),
    createdAt: now(),
  },
  (t) => [unique().on(t.launchId, t.position)],
);

/**
 * A place left by a world that won't be finished, waiting for a new world to take it. The new
 * world gets the same cell. Each world is replaced at most once, and a replacement is taken once.
 */
export const replacements = pgTable(
  "replacements",
  {
    id: id(),
    launchId: uuid()
      .notNull()
      .references(() => launches.id),
    replacedWorldId: uuid()
      .notNull()
      .unique()
      .references(() => worlds.id),
    cellKey: text().notNull(),
    cell: jsonb().$type<Record<string, string>>().notNull(),
    madeAt: now(),
    takenByWorldId: uuid()
      .unique()
      .references(() => worlds.id),
    takenAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.launchId, t.madeAt).where(sql`${t.takenByWorldId} is null`)],
);

/** A place in a world. `lastSeq` is the number of the newest thing this seat has been sent. */
export const seats = pgTable(
  "seats",
  {
    id: id(),
    worldId: uuid()
      .notNull()
      .references(() => worlds.id),
    key: text().notNull(),
    lastSeq: bigint({ mode: "number" }).notNull().default(0),
    /** The stage of the flow this seat is on. Null until someone first opens the seat. */
    stageKey: text(),
    /** Goes up each time what the seat should be shown changes. */
    flowVersion: integer().notNull().default(0),
    createdAt: now(),
  },
  (t) => [unique().on(t.worldId, t.key)],
);

/**
 * A person taking part. Someone who came by a study's link belongs to that launch, and holds one
 * of its seats. Someone who came by a seat's own link, for testing, has no launch.
 */
export const participants = pgTable(
  "participants",
  {
    id: id(),
    launchId: uuid().references(() => launches.id),
    /** The seat they were matched into. Null until then: before a seat they're on their own. */
    seatId: uuid().references(() => seats.id),
    /**
     * Where they are in the flow while they have no seat: a stage before the lobby, or the lobby.
     * Once they have a seat, the seat's own place is what counts and this is left as it was.
     */
    stageKey: text(),
    /** Goes up each time what they should be shown changes, while they have no seat. */
    flowVersion: integer().notNull().default(0),
    /** When they reached the lobby. Null once they're matched, or their part is over. */
    waitingSince: timestamp({ withTimezone: true }),
    /** When their last open connection went. Null while they have one. */
    awaySince: timestamp({ withTimezone: true }),
    /** For an AI in a seat: which of the study's agents it is. Null for a person. */
    agent: text(),
    /**
     * A scripted seat's stand-in (step 7a): it posts the round's script and nothing else. It's
     * presented as a person, and isn't one. False for a person and for an AI.
     */
    scripted: boolean().notNull().default(false),
    /** Who sent them, if the study recruits: `prolific` or `link` (ADR 40); `simulated` for a simulated player. */
    source: text(),
    /** Their id there, as it was given. It's what joins this study's data to the recruiter's. */
    externalId: text(),
    /** The recruiter's own names for its study and for this person's go at it. */
    externalStudyId: text(),
    externalSessionId: text(),
    /** How their part in the study ended. Written once, and never changed. */
    ending: text().$type<Ending>(),
    endedAt: timestamp({ withTimezone: true }),
    /**
     * When they, or a researcher, asked for everything they wrote to be withdrawn, and who:
     * `participant`, or the researcher's email. The words are overwritten later, at `withdrawnAt`,
     * once any bonus that depends on them has been worked out (decision record 34).
     */
    withdrawAskedAt: timestamp({ withTimezone: true }),
    withdrawAskedBy: text(),
    withdrawnAt: timestamp({ withTimezone: true }),
    /**
     * The language the app last spoke to them in (ADR 32): the study's before they have a seat,
     * and their cell's after. Written each time the app is told it. Null for an AI.
     */
    language: text(),
    createdAt: now(),
  },
  (t) => [
    // Built from the list in core, so a new ending is added in one place.
    check(
      "participants_ending",
      sql`${t.ending} in (${sql.raw(ENDINGS.map((ending) => `'${ending}'`).join(", "))})`,
    ),
    index("participants_seat").on(t.seatId),
    // One person of a launch for each id, however many times the id arrives.
    uniqueIndex("participants_one_per_id")
      .on(t.launchId, t.source, t.externalId)
      .where(sql`${t.externalId} is not null`),
    index("participants_external").on(t.source, t.externalId),
    index("participants_withdrawing")
      .on(t.withdrawAskedAt)
      .where(sql`${t.withdrawAskedAt} is not null and ${t.withdrawnAt} is null`),
    index("participants_away").on(t.awaySince).where(sql`${t.awaySince} is not null`),
    index("participants_waiting")
      .on(t.launchId, t.waitingSince)
      .where(sql`${t.waitingSince} is not null`),
    // A seat is given to one person of a launch. A seat's testing link can be used by many.
    uniqueIndex("participants_one_per_seat").on(t.seatId).where(sql`${t.launchId} is not null`),
  ],
);

/** A link that lets someone into a seat. Only the hash of its token is kept. */
export const seatLinks = pgTable("seat_links", {
  id: id(),
  seatId: uuid()
    .notNull()
    .references(() => seats.id),
  tokenHash: text().notNull().unique(),
  createdAt: now(),
});

/** A participant signed in on one browser. Its seat is the participant's. */
export const sessions = pgTable("sessions", {
  id: id(),
  participantId: uuid()
    .notNull()
    .references(() => participants.id),
  tokenHash: text().notNull().unique(),
  createdAt: now(),
});

/**
 * One open connection from a person, on one copy of the server. It has a seat once they do. A
 * person, and their seat, is online while there's a fresh one. Each copy keeps `seenAt` fresh for
 * its own, so a copy that dies stops counting.
 */
export const connections = pgTable(
  "connections",
  {
    id: id(),
    participantId: uuid()
      .notNull()
      .references(() => participants.id),
    seatId: uuid().references(() => seats.id),
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id),
    copyId: text().notNull(),
    seenAt: now(),
  },
  (t) => [
    index("connections_seat").on(t.seatId),
    index("connections_participant").on(t.participantId),
    index("connections_copy").on(t.copyId),
  ],
);

/** Where conversation happens inside a world. */
export const channels = pgTable(
  "channels",
  {
    id: id(),
    worldId: uuid()
      .notNull()
      .references(() => worlds.id),
    key: text().notNull(),
    createdAt: now(),
  },
  (t) => [unique().on(t.worldId, t.key)],
);

/**
 * A message as typed. Never changed, except that its text is overwritten if its writer withdraws.
 * What each seat is shown is on its delivery.
 */
export const messages = pgTable(
  "messages",
  {
    id: id(),
    channelId: uuid()
      .notNull()
      .references(() => channels.id),
    fromSeatId: uuid()
      .notNull()
      .references(() => seats.id),
    /** Made by the sender's app, so sending again after a lost connection isn't recorded twice. */
    clientId: text().notNull(),
    text: text().notNull(),
    /**
     * What it is (ADR 33): text, image or card. For an image `text` is its caption, and for a
     * card its line.
     */
    kind: text().$type<MessageKind>().notNull().default("text"),
    /** An image's or card's key in the study's files, and its marks. Null for plain text. */
    content: jsonb().$type<MessageContent>(),
    /**
     * Its length in characters, kept when the text is overwritten because its writer withdrew.
     * Null otherwise: the length is the text's.
     */
    chars: integer(),
    /** The suggested reply the sender pressed, if any, and which of the set it was. */
    suggestionId: uuid(),
    suggestionIndex: integer(),
    /** The stage the sender was on. Null only for a message stored before migration 0001. */
    stageKey: text(),
    sentAt: now(),
    /** The earlier message it quotes, for a reply (ADR 39). */
    replyTo: uuid().references((): AnyPgColumn => messages.id),
  },
  (t) => [unique().on(t.fromSeatId, t.clientId)],
);

/**
 * Every reaction to a message, in order: one row each time a seat reacts, changes its reaction,
 * or takes it back (an empty emoji). A seat's reaction now is its latest row (ADR 39).
 */
export const reactions = pgTable(
  "reactions",
  {
    id: id(),
    messageId: uuid()
      .notNull()
      .references(() => messages.id),
    seatId: uuid()
      .notNull()
      .references(() => seats.id),
    /** The emoji, or null when the seat took its reaction back. */
    emoji: text(),
    at: now(),
  },
  (t) => [index("reactions_message").on(t.messageId, t.at)],
);

/**
 * Each time a seat forwarded a message, and to which of the study's made-up chats. Nothing is
 * sent anywhere: this is the study's measure of passing a message on (ADR 39).
 */
export const forwards = pgTable(
  "forwards",
  {
    id: id(),
    messageId: uuid()
      .notNull()
      .references(() => messages.id),
    seatId: uuid()
      .notNull()
      .references(() => seats.id),
    /** The app's id for this forward, so a double tap on Send keeps one, as messages do. */
    clientId: text().notNull(),
    /** The chats picked, by their keys in the study, in the order they're listed. */
    chats: jsonb().$type<string[]>().notNull(),
    at: now(),
  },
  (t) => [uniqueIndex("forwards_client").on(t.seatId, t.clientId)],
);

/**
 * Each time a seat opened a card's article page: when, by the server's clock, when it was
 * closed, and the furthest down it was read, from 0 to 1.
 */
export const articleViews = pgTable(
  "article_views",
  {
    id: id(),
    messageId: uuid()
      .notNull()
      .references(() => messages.id),
    seatId: uuid()
      .notNull()
      .references(() => seats.id),
    /** The card's key in the study. */
    card: text().notNull(),
    openedAt: now(),
    closedAt: timestamp({ withTimezone: true }),
    furthest: real(),
  },
  (t) => [index("article_views_open").on(t.seatId, t.messageId).where(sql`${t.closedAt} is null`)],
);

/** What one seat is shown of one message, and when. The sender's own view is a delivery too. */
export const deliveries = pgTable(
  "deliveries",
  {
    id: id(),
    messageId: uuid()
      .notNull()
      .references(() => messages.id),
    toSeatId: uuid()
      .notNull()
      .references(() => seats.id),
    text: text().notNull(),
    label: text(),
    /** What this seat was shown it as, and of what. A copy of the message's, as text is. */
    kind: text().$type<MessageKind>().notNull().default("text"),
    content: jsonb().$type<MessageContent>(),
    /** What happened between sending and this delivery, in order. */
    steps: jsonb().notNull(),
    /** When the delay rule said it should arrive. */
    ruleAt: timestamp({ withTimezone: true }).notNull(),
    /** When it does arrive: later than `ruleAt` if it waits behind an earlier message. */
    deliverAt: timestamp({ withTimezone: true }).notNull(),
    releasedAt: timestamp({ withTimezone: true }),
    /** Its number in the seat's sequence, given when it's released. */
    seq: bigint({ mode: "number" }),
    /**
     * When this seat read it, for a scripted member's copy of the person's message: the
     * script's `read` setting, which turns the person's ticks to read then. Null if never.
     */
    readAt: timestamp({ withTimezone: true }),
    createdAt: now(),
  },
  (t) => [
    unique().on(t.toSeatId, t.seq),
    index("deliveries_due").on(t.deliverAt).where(sql`${t.releasedAt} is null`),
  ],
);

/**
 * What a seat answered to one question. Free text is a participant's own words, so answers live
 * here and nowhere else, as message text lives only in `messages`.
 */
export const answers = pgTable(
  "answers",
  {
    id: id(),
    /** Set for an answer given in a seat. */
    seatId: uuid().references(() => seats.id),
    /** Set for an answer given before a seat, on a stage before the lobby. */
    participantId: uuid().references(() => participants.id),
    stageKey: text().notNull(),
    questionKey: text().notNull(),
    value: jsonb().notNull(),
    at: now(),
  },
  (t) => [
    unique().on(t.seatId, t.stageKey, t.questionKey),
    unique().on(t.participantId, t.stageKey, t.questionKey),
    check("answers_whose", sql`(${t.seatId} is null) <> (${t.participantId} is null)`),
  ],
);

/**
 * An answer kept for the partner, to be shown at a later held stage. The answer itself, with its
 * words, stays in `answers`; this says who it is for, and when.
 */
export const heldItems = pgTable(
  "held_items",
  {
    id: id(),
    worldId: uuid()
      .notNull()
      .references(() => worlds.id),
    fromSeatId: uuid()
      .notNull()
      .references(() => seats.id),
    toSeatId: uuid()
      .notNull()
      .references(() => seats.id),
    answerId: uuid()
      .notNull()
      .references(() => answers.id),
    /** The stage it was written in. */
    stageKey: text().notNull(),
    questionKey: text().notNull(),
    /** The held stage where it's shown. */
    untilStageKey: text().notNull(),
    /** The round it was written about, if it was written in one. */
    round: integer(),
    /** How the word list judged a note: `flagged` is shown anyway, `withheld` is kept back. */
    screen: text(),
    /** The words of the list that matched, for the research team. Never shown to the partner. */
    matched: jsonb().$type<string[]>(),
    madeAt: now(),
  },
  (t) => [
    unique().on(t.answerId, t.toSeatId),
    index().on(t.toSeatId, t.untilStageKey),
    check("held_items_screen", sql`${t.screen} in ('flagged', 'withheld')`),
  ],
);

/** Which seat's split of a stage's money counts, drawn once for a world and stage. */
export const draws = pgTable(
  "draws",
  {
    id: id(),
    worldId: uuid()
      .notNull()
      .references(() => worlds.id),
    stageKey: text().notNull(),
    /** The seat whose split was drawn. */
    seatId: uuid()
      .notNull()
      .references(() => seats.id),
    at: now(),
  },
  (t) => [unique().on(t.worldId, t.stageKey)],
);

/** What a person is owed, in cents, for one reason. Once for each person and reason. */
export const ledger = pgTable(
  "ledger",
  {
    id: id(),
    launchId: uuid()
      .notNull()
      .references(() => launches.id),
    worldId: uuid()
      .notNull()
      .references(() => worlds.id),
    participantId: uuid()
      .notNull()
      .references(() => participants.id),
    /** For example `money:judge-2`. */
    reason: text().notNull(),
    amountCents: integer().notNull(),
    drawId: uuid()
      .notNull()
      .references(() => draws.id),
    /** Null until the payment that covers it is paid. */
    paymentId: uuid().references((): AnyPgColumn => payments.id),
    at: now(),
  },
  (t) => [
    unique().on(t.participantId, t.reason),
    check("ledger_amount_cents", sql`${t.amountCents} >= 0`),
  ],
);

/**
 * One world's bonus on Prolific, in cents. A world has at most one that isn't `refused` or
 * `failed`, so it can't be paid twice.
 */
export const payments = pgTable(
  "payments",
  {
    id: id(),
    launchId: uuid()
      .notNull()
      .references(() => launches.id),
    worldId: uuid()
      .notNull()
      .references(() => worlds.id),
    /** Prolific's id for the bonus. Null until it is set up. */
    prolificBonusId: text().unique(),
    amountCents: integer().notNull(),
    /** What Prolific is asked for in all, with its fees. Null until set up. */
    totalCents: integer(),
    status: text().notNull(),
    problem: text(),
    createdAt: now(),
    payingAt: timestamp({ withTimezone: true }),
    paidAt: timestamp({ withTimezone: true }),
    /** When it became `failed` or `refused`. The next try waits from here. */
    failedAt: timestamp({ withTimezone: true }),
    settledBy: text(),
  },
  (t) => [
    check(
      "payments_status",
      sql`${t.status} in (${sql.raw(PAYMENT_STATUSES.map((status) => `'${status}'`).join(", "))})`,
    ),
    check("payments_amount_cents", sql`${t.amountCents} >= 0`),
    check("payments_total_cents", sql`${t.totalCents} >= 0`),
    check("payments_problem", sql`char_length(${t.problem}) <= ${sql.raw(String(PROBLEM_MAX))}`),
    uniqueIndex("payments_one_live")
      .on(t.worldId)
      .where(sql`${t.status} not in ('refused', 'failed')`),
  ],
);

/**
 * Whether Prolific accepts our token, so every copy of the server's monitor can say. One row, and
 * the key is always `prolific`. The token itself is never stored.
 */
export const prolificStatus = pgTable(
  "prolific_status",
  {
    key: text().primaryKey().default("prolific"),
    /** When Prolific last refused the token, or null if it hasn't. */
    tokenRefusedAt: timestamp({ withTimezone: true }),
    problem: text(),
  },
  (t) => [
    check("prolific_status_one_row", sql`${t.key} = 'prolific'`),
    check(
      "prolific_status_problem",
      sql`char_length(${t.problem}) <= ${sql.raw(String(PROBLEM_MAX))}`,
    ),
  ],
);

/**
 * One running of an activity in a world. Its end time is here, in the database, so a restart or a
 * dropped connection can't lose the clock, and any copy of the server can end it.
 */
export const activityRuns = pgTable(
  "activity_runs",
  {
    id: id(),
    worldId: uuid()
      .notNull()
      .references(() => worlds.id),
    stageKey: text().notNull(),
    startedAt: timestamp({ withTimezone: true }).notNull(),
    /** Null for an activity that stays open. */
    endsAt: timestamp({ withTimezone: true }),
    endedAt: timestamp({ withTimezone: true }),
    endReason: text(),
  },
  (t) => [
    unique().on(t.worldId, t.stageKey),
    index("activity_runs_due").on(t.endsAt).where(sql`${t.endedAt} is null`),
  ],
);

/**
 * A problem someone reported while taking part, in their own words, with where they were when
 * they sent it. It ends nothing, and nobody else in their world is shown it.
 */
export const reports = pgTable(
  "reports",
  {
    id: id(),
    participantId: uuid()
      .notNull()
      .references(() => participants.id),
    launchId: uuid().references(() => launches.id),
    worldId: uuid().references(() => worlds.id),
    seatId: uuid().references(() => seats.id),
    stageKey: text(),
    text: text().notNull(),
    at: now(),
  },
  (t) => [index("reports_launch").on(t.launchId, t.at), index("reports_who").on(t.participantId)],
);

/**
 * Every call to a model: what it was for, which model and settings, what went in and what came
 * out, how long it took, and what it cost. Participants' words go to models, so they're here
 * too, beside the messages, and withdrawal has to reach this table.
 */
export const modelCalls = pgTable(
  "model_calls",
  {
    id: id(),
    purpose: text().notNull(),
    studyId: uuid()
      .notNull()
      .references(() => studies.id),
    launchId: uuid().references(() => launches.id),
    worldId: uuid().references(() => worlds.id),
    seatId: uuid().references(() => seats.id),
    provider: text().notNull(),
    modelAsked: text().notNull(),
    /** The key's fingerprint (`sha256:` and 12 hex digits), never the key. Null if no call was made. */
    keyId: text(),
    /** The API's address. Null if no call was made. */
    endpoint: text(),
    /** The model that answered. It differs from the one asked for when the provider fell back. */
    modelAnswered: text(),
    settings: jsonb().notNull(),
    input: jsonb().notNull(),
    output: jsonb(),
    /** ok, late, failed, refused, or over-budget. */
    status: text().notNull(),
    reason: text(),
    startedAt: now(),
    ms: integer().notNull(),
    inputTokens: integer(),
    outputTokens: integer(),
    cacheReadTokens: integer(),
    cacheWriteTokens: integer(),
    /** Null when nothing was charged, or the model has no price in the table. */
    costUsd: numeric({ precision: 12, scale: 6 }),
  },
  (t) => [
    index("model_calls_study").on(t.studyId),
    check(
      "model_calls_status",
      sql`${t.status} in ('ok', 'late', 'failed', 'refused', 'over-budget')`,
    ),
  ],
);

/**
 * Work for a model, waiting to be done by whichever copy of the server takes it first. A job is
 * taken by one copy at a time; one taken and never finished, by a copy that died, is taken again.
 */
export const modelJobs = pgTable(
  "model_jobs",
  {
    id: id(),
    /** `suggest`, `agent-reply` or `spell`. */
    kind: text().notNull(),
    seatId: uuid()
      .notNull()
      .references(() => seats.id),
    /** The delivery that called for it. */
    deliveryId: uuid().references(() => deliveries.id),
    /** The message a `spell` job is about. */
    messageId: uuid().references(() => messages.id),
    dueAt: now(),
    takenAt: timestamp({ withTimezone: true }),
    takenBy: text(),
    doneAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index("model_jobs_due").on(t.dueAt).where(sql`${t.doneAt} is null`),
    index("model_jobs_seat").on(t.seatId, t.kind),
  ],
);

/**
 * One line of a round's script, for one world: written when the round starts, with the times its
 * member shows typing and posts it, from the database's clock. Any copy of the server can take a
 * line that's due; its message's client id is the row's id, so a line taken twice is still sent
 * once.
 */
export const scriptLines = pgTable(
  "script_lines",
  {
    id: id(),
    worldId: uuid()
      .notNull()
      .references(() => worlds.id),
    stageKey: text().notNull(),
    /** Where the line is in its script, from 0. */
    line: integer().notNull(),
    /** The scripted seat that posts it. */
    seatId: uuid()
      .notNull()
      .references(() => seats.id),
    /** When its member starts typing it. The same as `dueAt` for a line with no typing. */
    typingAt: timestamp({ withTimezone: true }).notNull(),
    dueAt: timestamp({ withTimezone: true }).notNull(),
    typedAt: timestamp({ withTimezone: true }),
    takenAt: timestamp({ withTimezone: true }),
    takenBy: text(),
    doneAt: timestamp({ withTimezone: true }),
    /** `sent`, or `closed` when the round had ended before it was due. */
    outcome: text(),
    messageId: uuid().references(() => messages.id),
  },
  (t) => [
    unique().on(t.worldId, t.stageKey, t.line),
    index("script_lines_due").on(t.typingAt).where(sql`${t.doneAt} is null`),
  ],
);

/**
 * A scripted member's question, and the person's window to answer it (step 7a): one a round at
 * most. It opens as its line arrives and closes at its time, whatever the person does, so every
 * round takes as long. The first tap or typed message answers it.
 */
export const windows = pgTable(
  "windows",
  {
    id: id(),
    worldId: uuid()
      .notNull()
      .references(() => worlds.id),
    /** The person's seat: the one asked. */
    seatId: uuid()
      .notNull()
      .references(() => seats.id),
    stageKey: text().notNull(),
    /** The script line that asks, from 0. */
    line: integer().notNull(),
    /** The line that opened it, as posted. */
    askedBy: uuid()
      .notNull()
      .references(() => messages.id),
    openedAt: timestamp({ withTimezone: true }).notNull(),
    closesAt: timestamp({ withTimezone: true }).notNull(),
    answeredAt: timestamp({ withTimezone: true }),
    /** `quick` (a tapped quick reply) or `typed`. */
    how: text(),
    /** The quick reply tapped, by its key in the script. */
    quickKey: text(),
    /** The person's answer. */
    messageId: uuid().references(() => messages.id),
    closedAt: timestamp({ withTimezone: true }),
    /** `answered` or `missed`, once it has closed. */
    outcome: text(),
  },
  (t) => [
    unique().on(t.worldId, t.stageKey),
    index("windows_closing").on(t.closesAt).where(sql`${t.closedAt} is null`),
  ],
);

/** A set of suggested replies offered to one seat, and where they came from. */
export const suggestions = pgTable(
  "suggestions",
  {
    id: id(),
    seatId: uuid()
      .notNull()
      .references(() => seats.id),
    channelId: uuid()
      .notNull()
      .references(() => channels.id),
    /** The delivery they answer. */
    deliveryId: uuid().references(() => deliveries.id),
    items: jsonb().$type<string[]>().notNull(),
    /** `model` or `list`. */
    source: text().notNull(),
    /** The model call that made them, or was tried. */
    callId: uuid().references(() => modelCalls.id),
    at: now(),
  },
  (t) => [index("suggestions_seat").on(t.seatId, t.at)],
);

/** The append-only log. Written only by `recordEvent`. */
export const events = pgTable(
  "events",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    worldId: uuid().references(() => worlds.id),
    seatId: uuid().references(() => seats.id),
    /** Set where the event is about a person who has no seat, and wherever it's about a person. */
    participantId: uuid(),
    type: text().notNull(),
    payload: jsonb().notNull(),
    at: now(),
    clientId: text().unique(),
  },
  (t) => [index("events_world").on(t.worldId, t.id)],
);

/** One round of a task in a world: its map, who had which role, and how it ended. */
export const rounds = pgTable(
  "rounds",
  {
    id: id(),
    worldId: uuid()
      .notNull()
      .references(() => worlds.id),
    stageKey: text().notNull(),
    /** Counting from 1 among the rounds that aren't practice. */
    number: integer().notNull(),
    practice: boolean().notNull().default(false),
    /** The map set. Empty for a round without a task, such as a scripted group's chat. */
    map: text().notNull(),
    /** The channel state this round is in. Null for a round on a channel without states. */
    state: text(),
    /** Which role each seat took: the seat's key to the role's key. */
    roles: jsonb().$type<Record<string, string>>().notNull(),
    startedAt: now(),
    endedAt: timestamp({ withTimezone: true }),
    /** `timer`, `dropout`, `finish` or `report`. Null while the round is open. */
    endReason: text(),
    reached: boolean(),
    deviationPct: numeric({ mode: "number" }),
  },
  (t) => [unique().on(t.worldId, t.stageKey)],
);

/** One line drawn by a seat in a round. The points are kept here and nowhere else. */
export const strokes = pgTable(
  "strokes",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    worldId: uuid()
      .notNull()
      .references(() => worlds.id),
    seatId: uuid()
      .notNull()
      .references(() => seats.id),
    stageKey: text().notNull(),
    /** Made by the drawer's app, so sending again after a lost connection isn't stored twice. */
    clientId: text().notNull().unique(),
    kind: text().notNull(),
    points: jsonb().$type<Point[]>().notNull(),
    at: now(),
  },
  (t) => [index().on(t.seatId, t.stageKey, t.id)],
);

/** One try at a check by one seat. Which option was chosen is a key the study wrote. */
export const checkTries = pgTable(
  "check_tries",
  {
    id: id(),
    seatId: uuid()
      .notNull()
      .references(() => seats.id),
    stageKey: text().notNull(),
    try: integer().notNull(),
    option: text().notNull(),
    correct: boolean().notNull(),
    /** The channel state the check was about, which decided the right answer. */
    state: text().notNull(),
    at: now(),
  },
  (t) => [unique().on(t.seatId, t.stageKey, t.try)],
);

/**
 * What one mediator did to one message: a spell-check's proposed correction and how it came out,
 * or a filter's match. Words live here and in `messages` only, never in events. A filter that
 * matches nothing writes no row.
 */
export const mediations = pgTable(
  "mediations",
  {
    id: id(),
    messageId: uuid()
      .notNull()
      .references(() => messages.id),
    mediator: text().notNull(),
    /** `spell-check` or `filter`. */
    kind: text().notNull(),
    /**
     * Spell-check: pending, applied, unchanged, rejected, late, failed or over-budget.
     * Filter: flagged or withheld.
     */
    status: text().notNull(),
    /** The model's whole corrected text. */
    proposed: text(),
    checks: jsonb().$type<CheckResult[]>(),
    /** The filter's matched entries. */
    matched: text().array(),
    callId: uuid().references(() => modelCalls.id),
    /** The time a pending spell-check must be settled by. */
    dueBy: timestamp({ withTimezone: true }),
    startedAt: now(),
    doneAt: timestamp({ withTimezone: true }),
  },
  (t) => [unique().on(t.messageId, t.mediator)],
);
