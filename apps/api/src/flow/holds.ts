import type { FlowView, Stage } from "@eutropia/core";
import {
  answers,
  type Database,
  heldItems,
  participants,
  recordEvent,
  seats,
  type Transaction,
} from "@eutropia/db";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { announce } from "../hub.ts";
import { noteScreen } from "../mediators/filter.ts";
import type { Place } from "../place.ts";
import type { Value } from "./advance.ts";
import { roundAfter } from "./rounds.ts";

type Questions = Extract<Stage, { step: "questions" }>;

/** One answer just stored, with its id. */
export interface Stored {
  id: string;
  questionKey: string;
  value: Value;
}

/**
 * Keeps a stage's held answers for the partners, with the world's row locked: called by
 * `submitAnswers` once the answers are stored. For each of the stage's holds that was answered,
 * and whose `when` the answer is among if it has one, every other seat of the world that a person
 * holds gets one item. An AI reads nothing, so its seat gets none, and the writer never gets
 * their own. A note is screened by the study's word lists first: a withheld one is still kept,
 * for the research team, but its partner is never shown it.
 *
 * A partner already on the held stage, because they answered first, is told to look again.
 */
export async function makeHolds(
  tx: Transaction,
  place: Place,
  stage: Questions,
  stored: Stored[],
): Promise<void> {
  if (!stage.holds?.length) return;
  const partners = await tx
    .selectDistinct({ id: seats.id, stageKey: seats.stageKey })
    .from(seats)
    .innerJoin(participants, eq(participants.seatId, seats.id))
    .where(
      and(
        eq(seats.worldId, place.worldId),
        ne(seats.id, place.seatId),
        isNull(participants.agent),
        eq(participants.scripted, false),
      ),
    );
  if (partners.length === 0) return;
  const round = roundAfter(place.study.flow, stage.key)?.round.number ?? null;
  const touched = new Set<string>();

  for (const hold of stage.holds) {
    const answer = stored.find((candidate) => candidate.questionKey === hold.question);
    if (!answer) continue;
    if (hold.when && !hold.when.includes(String(answer.value))) continue;
    const screened =
      typeof answer.value === "string" ? noteScreen(place.study, answer.value) : null;
    for (const partner of partners) {
      const [made] = await tx
        .insert(heldItems)
        .values({
          worldId: place.worldId,
          fromSeatId: place.seatId,
          toSeatId: partner.id,
          answerId: answer.id,
          stageKey: stage.key,
          questionKey: hold.question,
          untilStageKey: hold.until,
          round,
          screen: screened?.screen ?? null,
          matched: screened?.matched ?? null,
        })
        .onConflictDoNothing()
        .returning({ id: heldItems.id });
      if (!made) continue;
      // Whether it was flagged or withheld, and never its words.
      await recordEvent(tx, {
        type: "held.made",
        worldId: place.worldId,
        seatId: place.seatId,
        payload: {
          heldId: made.id,
          stage: stage.key,
          question: hold.question,
          toSeat: partner.id,
          screen: screened?.screen ?? null,
        },
      });
      if (partner.stageKey === hold.until && screened?.screen !== "withheld") {
        touched.add(partner.id);
      }
    }
  }

  // What they're shown has changed, though their stage hasn't.
  for (const seatId of touched) {
    await tx
      .update(seats)
      .set({ flowVersion: sql`${seats.flowVersion} + 1` })
      .where(eq(seats.id, seatId));
    await announce(tx, { kind: "flow", worldId: place.worldId, seatId });
  }
}

type HeldView = Extract<FlowView, { kind: "held" }>;

/**
 * What a seat is shown on a held stage: everything held for it there, except what was withheld
 * and what was written by someone who asked to withdraw.
 * In round order, the items from outside any round first, then in the order of the stages and of
 * the questions in each. A note's words are shown as written. A request has no words: its label
 * says it all.
 */
export async function heldFor(
  db: Database,
  place: Place,
  stageKey: string,
): Promise<HeldView["items"]> {
  const rows = await db
    .select({
      round: heldItems.round,
      stageKey: heldItems.stageKey,
      questionKey: heldItems.questionKey,
      value: answers.value,
    })
    .from(heldItems)
    .innerJoin(answers, eq(answers.id, heldItems.answerId))
    .where(
      and(
        eq(heldItems.toSeatId, place.seatId),
        eq(heldItems.untilStageKey, stageKey),
        or(isNull(heldItems.screen), ne(heldItems.screen, "withheld")),
        // Nothing from someone who asked to withdraw, even before their words are overwritten.
        sql`not exists (
          select 1 from participants p
          where p.seat_id = ${heldItems.fromSeatId} and p.withdraw_asked_at is not null)`,
      ),
    );

  const { flow } = place.study;
  const placed = rows.flatMap((row) => {
    const at = flow.findIndex((stage) => stage.key === row.stageKey);
    const from = flow[at];
    if (from?.step !== "questions") return [];
    const asked = from.questions.findIndex((question) => question.key === row.questionKey);
    const question = from.questions[asked];
    const hold = from.holds?.find(
      (candidate) => candidate.question === row.questionKey && candidate.until === stageKey,
    );
    if (!question || !hold) return [];
    return [
      {
        order: [row.round ?? -1, at, asked],
        item: {
          round: row.round,
          label: hold.label.replaceAll("{round}", row.round === null ? "" : String(row.round)),
          text: question.kind === "text" && typeof row.value === "string" ? row.value : null,
        },
      },
    ];
  });
  return placed
    .toSorted((x, y) => {
      for (let i = 0; i < x.order.length; i++) {
        const diff = (x.order[i] ?? 0) - (y.order[i] ?? 0);
        if (diff !== 0) return diff;
      }
      return 0;
    })
    .map(({ item }) => item);
}
