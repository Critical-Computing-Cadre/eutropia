import { type Stage, type StudyDefinition, TOLD_KEY } from "@eutropia/core";
import {
  answers,
  type Database,
  launches,
  participants,
  readDefinition,
  recordEvent,
  type Transaction,
} from "@eutropia/db";
import { eq, sql } from "drizzle-orm";
import { announce } from "../hub.ts";
import {
  continueFrom,
  decline,
  faults,
  leaveTold,
  Over,
  Refused,
  submitAnswers,
  type Values,
} from "./advance.ts";
import { endSession } from "./endings.ts";

/**
 * A launch runs one frozen version, so its study never changes and is read once. Kept by launch:
 * there are as many as there are launches, not as many as there are people.
 */
const studies = new Map<string, Promise<StudyDefinition>>();

export function studyOfLaunch(
  db: Database | Transaction,
  launchId: string,
): Promise<StudyDefinition> {
  let known = studies.get(launchId);
  if (!known) {
    known = (async () => {
      const [launch] = await db
        .select({ versionId: launches.versionId })
        .from(launches)
        .where(eq(launches.id, launchId));
      if (!launch) throw new Error(`There's no launch ${launchId}.`);
      return readDefinition(db, launch.versionId);
    })();
    studies.set(launchId, known);
    known.catch(() => studies.delete(launchId));
  }
  return known;
}

/**
 * Puts someone who has no seat on a stage: records it, and tells their connections to look
 * again. Reaching the lobby starts their wait.
 */
export async function putOnAlone(
  tx: Transaction,
  participantId: string,
  stage: Stage,
  /** False for someone only just made: they have no connection yet to tell. */
  tell = true,
): Promise<void> {
  await tx
    .update(participants)
    .set({
      stageKey: stage.key,
      flowVersion: sql`${participants.flowVersion} + 1`,
      waitingSince: stage.step === "lobby" ? sql`clock_timestamp()` : null,
    })
    .where(eq(participants.id, participantId));
  await recordEvent(tx, {
    type: "stage.entered",
    participantId,
    payload: { stage: stage.key },
  });
  if (stage.step === "lobby") {
    await recordEvent(tx, { type: "lobby.entered", participantId, payload: { participantId } });
  }
  if (tell) await announce(tx, { kind: "person", participantId });
}

/**
 * Runs one change for someone who has no seat. Their own row is locked, so two presses at once
 * are taken one after the other. If they've been matched meanwhile, the press was for a stage
 * they've left, and nothing is done.
 */
async function alone<T>(
  db: Database,
  participantId: string,
  nothing: T,
  work: (tx: Transaction, study: StudyDefinition, stage: Stage) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const [person] = await tx
      .select()
      .from(participants)
      .where(eq(participants.id, participantId))
      .for("update");
    if (!person) throw new Error(`There's no participant ${participantId}.`);
    if (person.ending) throw new Over("Their part in the study is over.");
    if (person.seatId || !person.launchId) return nothing;
    const study = await studyOfLaunch(tx, person.launchId);
    const stage = study.flow.find((candidate) => candidate.key === person.stageKey);
    if (!stage) throw new Error(`The participant ${participantId} isn't on a stage of the study.`);
    return work(tx, study, stage);
  });
}

async function moveOnAlone(
  tx: Transaction,
  participantId: string,
  study: StudyDefinition,
  from: Stage,
): Promise<void> {
  const at = study.flow.findIndex((stage) => stage.key === from.key);
  if (at < 0) throw new Error(`The study ${study.name} has no stage ${from.key}.`);
  const next = study.flow[at + 1];
  if (next) await putOnAlone(tx, participantId, next);
}

/** The seat someone holds, or null if they haven't been matched. */
async function seatOf(db: Database, participantId: string): Promise<string | null> {
  const [person] = await db
    .select({ seatId: participants.seatId })
    .from(participants)
    .where(eq(participants.id, participantId));
  return person?.seatId ?? null;
}

/** Leaves a page or a link, for a person wherever they are: in a seat, or before one. */
export async function personContinue(
  db: Database,
  participantId: string,
  stageKey: string,
): Promise<void> {
  const seatId = await seatOf(db, participantId);
  if (seatId && stageKey === TOLD_KEY) return leaveTold(db, seatId, participantId);
  if (seatId) return continueFrom(db, seatId, stageKey, participantId);
  await alone(db, participantId, undefined, async (tx, study, stage) => {
    // The lobby isn't left by pressing anything.
    if (stage.key === stageKey && stage.step === "page") {
      await moveOnAlone(tx, participantId, study, stage);
    }
  });
}

/** A page's decline button, for a person wherever they are. */
export async function personDecline(
  db: Database,
  participantId: string,
  stageKey: string,
): Promise<void> {
  const seatId = await seatOf(db, participantId);
  if (seatId) return decline(db, seatId, stageKey, participantId);
  await alone(db, participantId, undefined, async (tx, _study, stage) => {
    if (stage.key !== stageKey || stage.step !== "page" || !stage.decline) {
      throw new Refused("This stage has no decline button.");
    }
    await endSession(tx, participantId, "declined");
    await tx
      .update(participants)
      .set({ flowVersion: sql`${participants.flowVersion} + 1` })
      .where(eq(participants.id, participantId));
    await announce(tx, { kind: "person", participantId });
  });
}

/** A stage's answers, for a person wherever they are. */
export async function personAnswers(
  db: Database,
  participantId: string,
  stageKey: string,
  values: Values,
): Promise<{ ok: true } | { ok: false; questions: string[] }> {
  const seatId = await seatOf(db, participantId);
  if (seatId) return submitAnswers(db, seatId, stageKey, values, participantId);
  return alone<{ ok: true } | { ok: false; questions: string[] }>(
    db,
    participantId,
    { ok: true },
    async (tx, study, stage) => {
      if (stage.key !== stageKey || stage.step !== "questions") return { ok: true };
      const wrong = faults(stage.questions, values);
      if (wrong.length > 0) return { ok: false, questions: wrong };
      const given = stage.questions.filter((question) => {
        const value = values[question.key];
        return value !== undefined && !(typeof value === "string" && value.trim() === "");
      });
      if (given.length > 0) {
        await tx.insert(answers).values(
          given.map((question) => ({
            participantId,
            stageKey,
            questionKey: question.key,
            value: values[question.key],
          })),
        );
      }
      await recordEvent(tx, {
        type: "answers.submitted",
        participantId,
        payload: { stage: stageKey, questions: given.map((question) => question.key) },
      });
      await moveOnAlone(tx, participantId, study, stage);
      return { ok: true };
    },
  );
}
