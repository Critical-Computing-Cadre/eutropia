import { z } from "zod";
import { SPELL_CHECK_STATUSES } from "./steps.ts";
import { ENDINGS } from "./study.ts";

const id = z.uuid();

/** Where one world's bonus payment can be. The database's check is built from this too. */
export const PAYMENT_STATUSES = [
  "refused",
  "set-up",
  "paying",
  "paid",
  "uncertain",
  "failed",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** The longest a `problem` may be, in events and in the database. */
export const PROBLEM_MAX = 500;

/** The payload of a payment event: ids, a status and amounts in cents. Never a token. */
function paymentEvent<Extra extends z.ZodRawShape = Record<never, never>>(extra?: Extra) {
  return z.strictObject({
    paymentId: id,
    worldId: id,
    status: z.enum(PAYMENT_STATUSES),
    amountCents: z.int().nonnegative(),
    totalCents: z.int().nonnegative().optional(),
    problem: z.string().max(PROBLEM_MAX).optional(),
    ...(extra ?? ({} as Extra)),
  });
}

/**
 * Every kind of event the log can hold, with the shape of its payload. Schemas are strict, so a
 * field that isn't listed is refused. Message text is never listed: the log says what happened,
 * and the words stay in one place, where withdrawal can remove them.
 */
export const eventPayloadSchemas = {
  /** A study's data was exported. Who asked, not what was in it. */
  "study.exported": z.strictObject({ studyId: id, launchId: id.nullable(), by: z.string() }),
  "study.imported": z.strictObject({ studyId: id, versionId: id, number: z.int().positive() }),
  /** A study was opened to participants. The seed is what its cells are worked out from. */
  "study.launched": z.strictObject({ launchId: id, studyId: id, versionId: id, seed: z.int() }),
  /** A launch stopped taking new people. Those already in carry on. */
  "study.stopped": z.strictObject({ launchId: id }),
  /** `launchId` and `position` are null for a world made on its own, for testing. */
  "world.created": z.strictObject({
    versionId: id,
    seats: z.int().positive(),
    launchId: id.nullable(),
    position: z.int().nonnegative().nullable(),
    cellKey: z.string(),
    /** For a study with roles: the seat that takes the first role, drawn at random. */
    firstSeat: z.string().optional(),
  }),
  /**
   * A world won't be finished by its pair: someone dropped, left, declined, or was moved on early.
   * Once for a world.
   */
  "world.incomplete": z.strictObject({
    worldId: id,
    because: z.enum(["dropped", "left", "declined", "moved"]),
  }),
  /** An incomplete world's place was taken by a new one, which got the same cell. */
  "world.replaced": z.strictObject({
    replacedWorldId: id,
    byWorldId: id,
    cell: z.record(z.string(), z.string()),
  }),
  /**
   * An answer was kept for the partner, to be shown at a later held stage. `screen` is how the
   * word list judged a note: `flagged` is shown anyway, `withheld` is kept back. Never the text.
   */
  "held.made": z.strictObject({
    heldId: id,
    stage: z.string(),
    question: z.string(),
    toSeat: id,
    screen: z.enum(["flagged", "withheld"]).nullable(),
  }),
  /** A stage's money was drawn: which seat's split counts. Once for a world and stage. */
  "bonus.drawn": z.strictObject({ worldId: id, stage: z.string(), seat: id }),
  /** A bonus is owed to someone, for a reason such as `money:judge-2`. In cents. */
  "bonus.owed": z.strictObject({
    participantId: id,
    reason: z.string(),
    amountCents: z.int().nonnegative(),
  }),
  /**
   * What happened to one world's bonus payment, in cents. `problem` says why, where it applies;
   * it never holds a token.
   */
  "payment.set-up": paymentEvent(),
  "payment.paid": paymentEvent(),
  "payment.refused": paymentEvent(),
  "payment.uncertain": paymentEvent(),
  "payment.failed": paymentEvent(),
  /** Someone settled an uncertain payment by hand, as paid or not paid. */
  "payment.settled": paymentEvent({ by: z.string(), as: z.enum(["paid", "not-paid"]) }),
  /** Someone paused, or resumed, a launch's payments. */
  "payments.paused": z.strictObject({ launchId: id, by: z.string() }),
  "payments.resumed": z.strictObject({ launchId: id, by: z.string() }),
  "session.started": z.strictObject({ sessionId: id, participantId: id }),
  /** Someone's part in the study is over, and how. It happens once for each participant. */
  "session.ended": z.strictObject({ participantId: id, ending: z.enum(ENDINGS) }),
  /**
   * Someone asked for everything they wrote to be withdrawn: themselves (`participant`), or a
   * researcher, by email. Their words are overwritten later, at `withdrawal.done`.
   */
  "withdrawal.asked": z.strictObject({ participantId: id, by: z.string().min(1) }),
  /** Someone offered withdrawal chose to keep what they wrote. */
  "withdrawal.kept": z.strictObject({ participantId: id }),
  /** What someone wrote was overwritten: how many rows of each table. Never the words. */
  "withdrawal.done": z.strictObject({
    participantId: id,
    rows: z.record(z.string(), z.int().nonnegative()),
  }),
  /** Someone reached a lobby, and began to wait for a partner. */
  "lobby.entered": z.strictObject({ participantId: id }),
  /** Someone was matched out of a lobby into a seat, after waiting this long. */
  "lobby.matched": z.strictObject({ participantId: id, waitedMs: z.int().nonnegative() }),
  /** Someone was given this seat by being matched into its world. */
  "seat.filled": z.strictObject({ participantId: id }),
  /**
   * A seat was sent on early, from the stage it was on to one it can finish, because its partner
   * left or someone reported. `skipped` are the stages passed over.
   */
  "seat.moved": z.strictObject({
    from: z.string(),
    to: z.string(),
    because: z.enum(["partner-left", "reported"]),
    skipped: z.array(z.string()),
  }),
  /**
   * Someone with an id from a recruiter was turned away at a study's link: their id is on a
   * blocklist, or they took part in an earlier launch of the study.
   */
  "entry.refused": z.strictObject({
    launchId: id,
    reason: z.enum(["blocked", "taken-part"]),
    externalId: z.string(),
  }),
  /** A model was called. What went in and came out is in `model_calls`, never here. */
  "model.called": z.strictObject({
    callId: id,
    purpose: z.enum(["suggest", "agent", "spell"]),
    status: z.enum(["ok", "late", "failed", "refused", "over-budget"]),
    ms: z.int().nonnegative(),
  }),
  /** Suggested replies were offered to a seat. The replies themselves are in `suggestions`. */
  "suggestions.offered": z.strictObject({
    suggestionId: id,
    source: z.enum(["model", "list"]),
    count: z.int().nonnegative(),
  }),
  /** Someone sent a message that began as a suggestion: which, and whether they changed it. */
  "suggestion.used": z.strictObject({
    suggestionId: id,
    index: z.int().nonnegative(),
    changed: z.boolean(),
  }),
  /** An AI took a seat: one the study gives to an AI, or as the partner of someone nobody came for. */
  "agent.joined": z.strictObject({
    participantId: id,
    agent: z.string(),
    reason: z.enum(["seat", "fallback"]),
  }),
  /** An AI sent a message. The words are in `messages`; the call is in `model_calls`. */
  "agent.replied": z.strictObject({ participantId: id, callId: id }),
  "message.sent": z.strictObject({ messageId: id, channelId: id, length: z.int().nonnegative() }),
  "delivery.created": z.strictObject({
    deliveryId: id,
    messageId: id,
    /** When the delay rule said it should arrive. */
    ruleAt: z.iso.datetime(),
    /** When it will arrive, which is later if it waits behind an earlier message. */
    deliverAt: z.iso.datetime(),
  }),
  "delivery.released": z.strictObject({ deliveryId: id, seq: z.int().positive() }),
  "seat.connected": z.strictObject({ sessionId: id }),
  "seat.disconnected": z.strictObject({ sessionId: id, reason: z.enum(["closed", "silent"]) }),
  "typing.started": z.strictObject({ channelId: id }),
  "typing.stopped": z.strictObject({ channelId: id }),
  /** A seat arrived at a stage of its flow. */
  "stage.entered": z.strictObject({ stage: z.string() }),
  /** Which questions were answered. What was answered is in the answers table, not here. */
  "answers.submitted": z.strictObject({ stage: z.string(), questions: z.array(z.string()) }),
  /**
   * Someone tried a check: which try it was, the option they chose (a key the study wrote, never
   * words they typed), and whether it was right.
   */
  "check.tried": z.strictObject({
    stage: z.string(),
    try: z.int().positive(),
    option: z.string(),
    correct: z.boolean(),
  }),
  /** A seat passed a check without seeing it, because it doesn't ask about the state ahead. */
  "check.skipped": z.strictObject({ stage: z.string() }),
  /**
   * A spell-check settled, once: how it came out and how long it took. Never the typed or the
   * corrected text; those are in `messages` and `mediations`.
   */
  "mediation.done": z.strictObject({
    messageId: id,
    mediator: z.string(),
    status: z.enum(SPELL_CHECK_STATUSES),
    ms: z.int().nonnegative(),
  }),
  /**
   * A filter matched a message and flagged it, or withheld it from the other seats. `count` is how
   * many entries matched, never which.
   */
  "message.flagged": z.strictObject({
    messageId: id,
    mediator: z.string(),
    action: z.enum(["flag", "withhold"]),
    count: z.int().positive(),
  }),
  "link.opened": z.strictObject({ stage: z.string() }),
  /** An image message was opened full size, and closed again (ADR 33). */
  "image.opened": z.strictObject({ messageId: id }),
  "image.closed": z.strictObject({ messageId: id }),
  /** Someone opened a round's group from the chat list, which starts the round (step 7a). */
  "chat.opened": z.strictObject({ stage: z.string() }),
  /** One of the study's made-up chats was tapped on the chat list. It opens nothing (step 7b). */
  "chat.tapped": z.strictObject({ stage: z.string(), chat: z.string() }),
  /** A call button in a group's header was tapped. Calls aren't available (step 7b). */
  "call.tapped": z.strictObject({ stage: z.string(), kind: z.enum(["voice", "video"]) }),
  /** The forward sheet opened for a message (step 7b). */
  "forward.opened": z.strictObject({ stage: z.string(), messageId: id }),
  /** A message was forwarded to these of the study's made-up chats. Nothing was sent. */
  "forward.sent": z.strictObject({
    stage: z.string(),
    messageId: id,
    chats: z.array(z.string()),
  }),
  /** The forward sheet closed without sending. */
  "forward.cancelled": z.strictObject({ stage: z.string(), messageId: id }),
  /**
   * A scripted member's line was skipped: a reaction to the person's answer, when they gave none
   * (step 7b). `line` is its place in the script, from 0.
   */
  "script.skipped": z.strictObject({ stage: z.string(), line: z.int().nonnegative() }),
  /**
   * A scripted member's question arrived, and the person's window to answer it opened. It stays
   * open until `closesAt`, whatever they do (step 7a).
   */
  "window.opened": z.strictObject({ stage: z.string(), windowId: id, closesAt: z.iso.datetime() }),
  /**
   * The person answered a window, by tapping a quick reply (`key` says which) or with a message
   * they typed. Only the first answer counts; anything after it is just a message.
   */
  "window.answered": z.strictObject({
    stage: z.string(),
    windowId: id,
    how: z.enum(["quick", "typed"]),
    messageId: id,
    key: z.string().nullable(),
  }),
  /** A window's time ran out: `answered` if the person answered it, `missed` if not. */
  "window.closed": z.strictObject({
    stage: z.string(),
    windowId: id,
    outcome: z.enum(["answered", "missed"]),
  }),
  /** An activity began for everyone on it. `endsAt` is null if it stays open. */
  "activity.started": z.strictObject({ stage: z.string(), endsAt: z.iso.datetime().nullable() }),
  /**
   * `dropout`: someone left the world, and the study's rule ended it for the others. `finish`:
   * someone pressed Finish. `report`: someone reported a problem, and the study's `reports` rule
   * ended it for both.
   */
  "activity.ended": z.strictObject({
    stage: z.string(),
    reason: z.enum(["timer", "dropout", "finish", "report"]),
  }),
  /**
   * A round was scored: whether the path reached the end, and how far it strayed. Null when
   * nothing was drawn, or the map has no route.
   */
  "round.scored": z.strictObject({
    stage: z.string(),
    reached: z.boolean(),
    deviationPct: z.number().nullable(),
  }),
  /** A stroke was saved. Its points are in `strokes`, never here. */
  "stroke.saved": z.strictObject({ stage: z.string(), kind: z.string() }),
  /** Someone reported a problem. What they wrote is in the reports table, not here. */
  "problem.reported": z.strictObject({ participantId: id, reportId: id }),
  /** Someone's last open connection went. */
  "participant.away": z.strictObject({ participantId: id }),
  /** Someone who was away connected again, after this long. */
  "participant.back": z.strictObject({ participantId: id, awayMs: z.int().nonnegative() }),
} as const;

export type EventType = keyof typeof eventPayloadSchemas;
export type EventPayload<T extends EventType> = z.infer<(typeof eventPayloadSchemas)[T]>;
