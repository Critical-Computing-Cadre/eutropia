import {
  completeStages,
  lobbyOf,
  type Question,
  type Stage,
  type StudyDefinition,
  stateAhead,
  TOLD_KEY,
} from "@eutropia/core";
import {
  answers,
  checkTries,
  type Database,
  participants,
  recordEvent,
  seats,
  type Transaction,
} from "@eutropia/db";
import { and, count, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { applyRule, chatAhead, stayingSeats } from "../dropouts.ts";
import { announce } from "../hub.ts";
import { type Place, placeOf } from "../place.ts";
import { noteIncomplete } from "../replace.ts";
import { arriveAt, stopChats } from "./activity.ts";
import { endSession, hasEnded } from "./endings.ts";
import { makeHolds } from "./holds.ts";

/** Free text longer than this is refused. It's a survey answer, not an essay. */
export const MAX_ANSWER_LENGTH = 10_000;

/**
 * Thrown when someone asks for a change they can't have: their part in the study is over, or the
 * page they're on has no such button. Whoever asked is told it didn't go through.
 */
export class Refused extends Error {}

/**
 * The refusal for someone whose part in the study is over. Whoever asked isn't told it failed:
 * it's nearly always a second press of the button that ended it, and that button worked.
 */
export class Over extends Refused {}

/**
 * Runs one change to a seat's place. The world's row is locked first, so two seats of one world
 * never change its flow at the same moment, and a seat's stage is read only once that's held.
 * The lock order everywhere is in ADR 29 ("Lock order").
 * When it's done for a person, by `who`, it's refused if their part in the study is over.
 */
export async function inWorld<T>(
  db: Database,
  seatId: string,
  work: (tx: Transaction, place: Place, stage: Stage | null) => Promise<T>,
  who?: string,
): Promise<T> {
  const place = await placeOf(db, seatId);
  return db.transaction(async (tx) => {
    // The world before any of its seats, as everywhere.
    await tx.execute(sql`select id from worlds where id = ${place.worldId} for update`);
    if (who && (await hasEnded(tx, who))) throw new Over("Their part in the study is over.");
    const [seat] = await tx
      .select({ stageKey: seats.stageKey })
      .from(seats)
      .where(eq(seats.id, seatId));
    const stage = place.study.flow.find((candidate) => candidate.key === seat?.stageKey) ?? null;
    return work(tx, place, stage);
  });
}

/**
 * The stages a seat goes through. A seat is never in the lobby: people are matched into seats, or
 * put straight into one by its testing link, which then goes through every other stage.
 */
const inSeat = (flow: Stage[]) => flow.filter((stage) => stage.step !== "lobby");

/** Whether a check has no answer for the state it's about, in this seat's cell. */
function skipsCheck(place: Place, stage: Extract<Stage, { step: "check" }>): boolean {
  const state = stateAhead(place.study, place.cell, stage.key, stage.channel);
  return state !== null && stage.answers[state] === undefined;
}

/** Puts a seat on a stage: records it, and tells whoever holds the seat to look again. */
export async function putOn(tx: Transaction, place: Place, stage: Stage): Promise<void> {
  await tx
    .update(seats)
    .set({ stageKey: stage.key, flowVersion: sql`${seats.flowVersion} + 1` })
    .where(eq(seats.id, place.seatId));
  await recordEvent(tx, {
    type: "stage.entered",
    worldId: place.worldId,
    seatId: place.seatId,
    payload: { stage: stage.key },
  });
  await announce(tx, { kind: "flow", worldId: place.worldId, seatId: place.seatId });
  if (stage.step === "activity") await arriveAt(tx, place, stage);
  if (stage.step === "end") {
    // Reaching the end is finishing, for whoever holds the seat. Someone who had already ended
    // another way keeps that ending.
    const holders = await tx
      .select({ id: participants.id })
      .from(participants)
      .where(and(eq(participants.seatId, place.seatId), isNull(participants.ending)));
    for (const holder of holders) await endSession(tx, holder.id, "finished");
  }
  // A check that doesn't ask about the state ahead is passed by every seat without being seen.
  if (stage.step === "check" && skipsCheck(place, stage)) {
    await recordEvent(tx, {
      type: "check.skipped",
      worldId: place.worldId,
      seatId: place.seatId,
      payload: { stage: stage.key },
    });
    await moveOn(tx, place, stage);
    return;
  }
  // An AI's seat, and a scripted one, go past pages, questions, links, tellings, checks, held
  // pages and withdraw pages by themselves: they read nothing, answer nothing, try nothing,
  // withdraw nothing, and go out to no survey.
  if (
    stage.step === "withdraw" ||
    stage.step === "page" ||
    stage.step === "held" ||
    stage.step === "questions" ||
    stage.step === "link" ||
    stage.step === "telling" ||
    stage.step === "check"
  ) {
    // A scripted seat is one by the study, whoever holds it, so a seat's testing link works too.
    const scripted = place.study.seats.find((seat) => seat.key === place.key)?.scripted;
    const [ai] = scripted
      ? [{ id: "" }]
      : await tx
          .select({ id: participants.id })
          .from(participants)
          .where(and(eq(participants.seatId, place.seatId), isNotNull(participants.agent)));
    if (ai) await moveOn(tx, place, stage);
  }
}

/**
 * Puts a seat on the page that tells its person their partner is an AI. It's outside the flow:
 * pressing Start puts the seat on the stage after the lobby.
 */
export async function putOnTold(tx: Transaction, place: Place): Promise<void> {
  await tx
    .update(seats)
    .set({ stageKey: TOLD_KEY, flowVersion: sql`${seats.flowVersion} + 1` })
    .where(eq(seats.id, place.seatId));
  await recordEvent(tx, {
    type: "stage.entered",
    worldId: place.worldId,
    seatId: place.seatId,
    payload: { stage: TOLD_KEY },
  });
  await announce(tx, { kind: "flow", worldId: place.worldId, seatId: place.seatId });
}

/** The first stage a seat is on once its world is made: the one after the lobby. */
export function afterLobby(study: StudyDefinition): Stage {
  const next = study.flow[lobbyOf(study).index + 1];
  if (!next) throw new Error(`The study ${study.name} has nothing after its lobby.`);
  return next;
}

/** Start, on the page that says the partner is an AI: on to the stage after the lobby. */
export async function leaveTold(db: Database, seatId: string, who: string): Promise<void> {
  const place = await placeOf(db, seatId);
  await db.transaction(async (tx) => {
    // The world before any of its seats, as everywhere.
    await tx.execute(sql`select id from worlds where id = ${place.worldId} for update`);
    if (await hasEnded(tx, who)) throw new Over("Their part in the study is over.");
    const [seat] = await tx
      .select({ stageKey: seats.stageKey })
      .from(seats)
      .where(eq(seats.id, seatId));
    // A second press, from another window, finds the seat has moved on, and does nothing.
    if (seat?.stageKey !== TOLD_KEY) return;
    await putOn(tx, place, afterLobby(place.study));
  });
}

/** Moves a seat to the stage after `from`. On the last stage, it stays. */
export async function moveOn(tx: Transaction, place: Place, from: Stage): Promise<void> {
  const stages = inSeat(place.study.flow);
  const next = stages[stages.findIndex((stage) => stage.key === from.key) + 1];
  if (next) await putOn(tx, place, next);
}

/** Why a seat was sent on early: its partner left, or someone in its world reported a problem. */
export type MoveReason = "partner-left" | "reported";

/**
 * Sends a seat on early to a named stage, with the world's row locked: ends any chat under way in
 * its world, records the move and the stages it passes over, and puts the seat on the stage as
 * `putOn` does, so a check it doesn't see, or an AI's seat, still goes on from there. What the
 * seat is told about why comes from the recorded move (see `noticeAt` in view.ts).
 *
 * A seat already on the stage or past it stays where it is, and nothing is recorded: that's how
 * two reports at once, or a report and a dropout, move each seat only once. Returns whether the
 * seat moved.
 */
export async function moveTo(
  tx: Transaction,
  place: Place,
  toStageKey: string,
  because: MoveReason,
): Promise<boolean> {
  const stages = inSeat(place.study.flow);
  const to = stages.findIndex((stage) => stage.key === toStageKey);
  const target = stages[to];
  if (!target) throw new Error(`The study ${place.study.name} has no stage ${toStageKey}.`);
  const [seat] = await tx
    .select({ stageKey: seats.stageKey })
    .from(seats)
    .where(eq(seats.id, place.seatId));
  const from = seat?.stageKey ?? null;
  // A seat with no stage yet is before the first. One on the page that says the partner is an AI
  // is just before the stage after the lobby.
  const at =
    from === null
      ? -1
      : from === TOLD_KEY
        ? stages.findIndex((stage) => stage.key === afterLobby(place.study).key) - 1
        : stages.findIndex((stage) => stage.key === from);
  if (at >= to) return false;

  const skipped = stages.slice(at + 1, to).map((stage) => stage.key);
  await stopChats(tx, place.worldId, because === "reported" ? "report" : "dropout");
  await recordEvent(tx, {
    type: "seat.moved",
    worldId: place.worldId,
    seatId: place.seatId,
    payload: { from: from ?? "", to: target.key, because, skipped },
  });
  await putOn(tx, place, target);
  // Moved off, or past, a stage the world needs answered: it may not be complete now. That
  // includes the stage the seat was on, if it hadn't answered it; noteIncomplete works it out.
  if ((completeStages(place.study, place.cell) ?? []).length > 0) {
    await noteIncomplete(tx, place.worldId, "moved");
  }
  return true;
}

/**
 * After a report is kept: if the study says a report ends the chat, and the one who reported is
 * in a chat and still taking part, every seat of their world still taking part is sent on to the
 * study's stage. Anywhere else the report is only recorded.
 */
export async function endChatOnReport(db: Database, participantId: string): Promise<void> {
  const [person] = await db
    .select({ seatId: participants.seatId })
    .from(participants)
    .where(eq(participants.id, participantId));
  if (!person?.seatId) return;
  await inWorld(db, person.seatId, async (tx, place, stage) => {
    const goTo = place.study.reports?.goTo;
    // A second report, a moment after the first, finds the seat has already moved on.
    if (!goTo || stage?.step !== "activity" || (await hasEnded(tx, participantId))) return;
    for (const seatId of await stayingSeats(tx, place.worldId)) {
      await moveTo(tx, await placeOf(tx, seatId), goTo, "reported");
    }
  });
}

/** Starts a seat on the first stage, the first time someone opens it. Does nothing after that. */
export async function enterFlow(db: Database, seatId: string): Promise<void> {
  await inWorld(db, seatId, async (tx, place) => {
    // Only a seat with no stage at all. One on the "told" page has a stage outside the flow.
    const [seat] = await tx
      .select({ stageKey: seats.stageKey })
      .from(seats)
      .where(eq(seats.id, seatId));
    const [first] = inSeat(place.study.flow);
    if (seat?.stageKey === null && first) await putOn(tx, place, first);
  });
}

/**
 * Leaves a page, a link, a score or a telling, or a check once its answer has been shown. Asked
 * about any other stage than the one the seat is on, it does nothing: a second press, or one sent
 * again after a lost connection, mustn't skip a stage.
 */
export async function continueFrom(
  db: Database,
  seatId: string,
  stageKey: string,
  who?: string,
): Promise<void> {
  await inWorld(
    db,
    seatId,
    async (tx, place, stage) => {
      if (stage?.key !== stageKey) return;
      // A round's score, and what the partner held for this seat, are left the way a page is, by each person in their own time.
      if (
        stage.step === "page" ||
        stage.step === "link" ||
        stage.step === "score" ||
        stage.step === "telling" ||
        stage.step === "held"
      ) {
        await moveOn(tx, place, stage);
      }
      // Continue on a withdraw page is its keep button.
      if (stage.step === "withdraw") {
        if (who) {
          await recordEvent(tx, {
            type: "withdrawal.kept",
            worldId: place.worldId,
            seatId: place.seatId,
            participantId: who,
            payload: { participantId: who },
          });
        }
        await moveOn(tx, place, stage);
      }
      // A check is left by a right answer. Continue only takes someone past the answer they were
      // shown once their tries ran out, and none was right.
      if (stage.step === "check") {
        const [tried] = await tx
          .select({
            tries: count(),
            right: sql<number>`count(*) filter (where ${checkTries.correct})`.mapWith(Number),
          })
          .from(checkTries)
          .where(and(eq(checkTries.seatId, seatId), eq(checkTries.stageKey, stage.key)));
        if (tried && tried.tries >= stage.tries && tried.right === 0) {
          await moveOn(tx, place, stage);
        }
      }
    },
    who,
  );
}

/**
 * The second button on a page that has one: ends this person's part as `declined`. Their seat
 * stays on the page, since declining isn't a step forward. Refused on any stage without the
 * button, so nobody can end this way where the study doesn't offer it.
 */
export async function decline(
  db: Database,
  seatId: string,
  stageKey: string,
  who: string,
): Promise<void> {
  await inWorld(
    db,
    seatId,
    async (tx, place, stage) => {
      if (stage?.key !== stageKey || stage.step !== "page" || !stage.decline) {
        throw new Refused("This stage has no decline button.");
      }
      await endSession(tx, who, "declined");
      await noteIncomplete(tx, place.worldId, "declined");
      // Declining in a seat is leaving a partner, as leaving is. If a chat is still ahead of
      // them, the study's rule is applied to the others, or they'd wait for nobody.
      const [person] = await tx
        .select({ launchId: participants.launchId })
        .from(participants)
        .where(eq(participants.id, who));
      if (person?.launchId && (await chatAhead(tx, place.worldId, place.study))) {
        await applyRule(tx, place.worldId, place.study, who);
        return;
      }
      // What they're shown has changed, though their stage hasn't.
      await tx
        .update(seats)
        .set({ flowVersion: sql`${seats.flowVersion} + 1` })
        .where(eq(seats.id, seatId));
      await announce(tx, { kind: "flow", worldId: place.worldId, seatId });
    },
    who,
  );
}

/** Records that the app sent someone out to a link. */
export async function noteOpened(db: Database, seatId: string, stageKey: string): Promise<void> {
  await inWorld(db, seatId, async (tx, place, stage) => {
    if (stage?.key !== stageKey || stage.step !== "link") return;
    await recordEvent(tx, {
      type: "link.opened",
      worldId: place.worldId,
      seatId,
      payload: { stage: stage.key },
    });
  });
}

/** One answer: words, a number, or a split's whole number for each row. */
export type Value = string | number | Record<string, number>;
export type Values = Record<string, Value>;

function blank(value: Value | undefined): boolean {
  return value === undefined || (typeof value === "string" && value.trim() === "");
}

function fits(question: Question, value: Value): boolean {
  switch (question.kind) {
    case "scale":
      return (
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= question.min &&
        value <= question.max
      );
    case "choice":
      return question.options.some((option) => option.key === value);
    case "text":
      return (
        typeof value === "string" &&
        value.length <= (question.maxLength ?? MAX_ANSWER_LENGTH) &&
        // Postgres can't store a NUL, or half of a character such as a cut-off emoji.
        !value.includes("\u0000") &&
        value.isWellFormed()
      );
    case "number":
      return (
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= question.min &&
        value <= question.max
      );
    case "split":
      return splits(question, value);
  }
}

/**
 * Whether a split shares out its total: a value for every row and no other, each a whole number
 * of steps, none below nothing, and adding up to the total exactly.
 */
function splits(question: Extract<Question, { kind: "split" }>, value: Value): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const rows = question.rows.map((row) => row.key);
  if (Object.keys(value).length !== rows.length) return false;
  let sum = 0;
  for (const row of rows) {
    const given = value[row];
    if (typeof given !== "number" || !Number.isInteger(given) || given < 0) return false;
    if (given % question.step !== 0) return false;
    sum += given;
  }
  return sum === question.total;
}

/** The keys of the questions these answers get wrong, in the order the questions are asked. */
export function faults(questions: Question[], values: Values): string[] {
  const found = questions
    .filter((question) => {
      const value = values[question.key];
      if (value === undefined || blank(value)) return !question.optional;
      return !fits(question, value);
    })
    .map((question) => question.key);
  const asked = new Set(questions.map((question) => question.key));
  return [...found, ...Object.keys(values).filter((key) => !asked.has(key))];
}

/**
 * Stores a stage's answers and moves on. Nothing is stored unless every answer is right. Sent
 * again for a stage the seat has left, it does nothing and says ok: the first answers stand.
 */
export async function submitAnswers(
  db: Database,
  seatId: string,
  stageKey: string,
  values: Values,
  who?: string,
): Promise<{ ok: true } | { ok: false; questions: string[] }> {
  return inWorld(
    db,
    seatId,
    async (tx, place, stage) => {
      if (stage?.key !== stageKey || stage.step !== "questions") return { ok: true };
      const wrong = faults(stage.questions, values);
      if (wrong.length > 0) return { ok: false, questions: wrong };

      const given = stage.questions.filter((question) => !blank(values[question.key]));
      const stored =
        given.length === 0
          ? []
          : await tx
              .insert(answers)
              .values(
                given.map((question) => ({
                  seatId,
                  stageKey,
                  questionKey: question.key,
                  value: values[question.key],
                })),
              )
              .returning({ id: answers.id, questionKey: answers.questionKey });
      await recordEvent(tx, {
        type: "answers.submitted",
        worldId: place.worldId,
        seatId,
        payload: { stage: stageKey, questions: given.map((question) => question.key) },
      });
      // Under the world's lock this already holds, so two seats answering at once hold once each.
      await makeHolds(
        tx,
        place,
        stage,
        stored.map((row) => ({ ...row, value: values[row.questionKey] as Value })),
      );
      await moveOn(tx, place, stage);
      return { ok: true };
    },
    who,
  );
}
