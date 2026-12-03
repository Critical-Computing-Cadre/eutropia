import { type Stage, stateAhead } from "@eutropia/core";
import { checkTries, type Database, recordEvent, seats, type Transaction } from "@eutropia/db";
import { and, eq, sql } from "drizzle-orm";
import { announce } from "../hub.ts";
import type { Place } from "../place.ts";
import { inWorld, moveOn } from "./advance.ts";

/**
 * Tellings and checks: a page about the state of a channel's next round, and a question about it
 * with a few tries. Which state that is comes from the world's cell, so two people in different
 * cells are told, and checked on, different things at the same place in the flow.
 */

type About = Extract<Stage, { step: "telling" | "check" }>;

/** One try at a check, as the seat's person made it. */
export interface Try {
  option: string;
  correct: boolean;
}

/** The state a telling or a check is about: that of the next round on its channel. */
export function stateOf(place: Place, stage: About): string {
  const state = stateAhead(place.study, place.cell, place.study.flow.indexOf(stage), stage.channel);
  if (state === null) {
    throw new Error(`The stage ${stage.key} has no round with a state ahead of it.`);
  }
  return state;
}

/** A seat's tries at a check, first to last. */
export async function triesAt(
  db: Database | Transaction,
  seatId: string,
  stageKey: string,
): Promise<Try[]> {
  return db
    .select({ option: checkTries.option, correct: checkTries.correct })
    .from(checkTries)
    .where(and(eq(checkTries.seatId, seatId), eq(checkTries.stageKey, stageKey)))
    .orderBy(checkTries.try);
}

/**
 * What a check shows, given the tries made at it: how many are left, how the last one went, and
 * the right answer once none are left and none was right.
 */
export function checkParts(place: Place, stage: Extract<Stage, { step: "check" }>, tries: Try[]) {
  const triesLeft = Math.max(stage.tries - tries.length, 0);
  const newest = tries.at(-1);
  const passed = tries.some((tried) => tried.correct);
  return {
    text: stage.text,
    options: stage.options,
    tries: stage.tries,
    triesLeft,
    last: newest ? { option: newest.option, correct: newest.correct } : null,
    answer: triesLeft === 0 && !passed ? (stage.answers[stateOf(place, stage)] ?? null) : null,
  };
}

/**
 * One try at a check. `tryNumber` is the try the app was showing, counting from 1. Sent for a
 * stage the seat isn't on, for a try that isn't the next one, or once no tries are left, it does
 * nothing and says ok, so a second press never counts twice. An option the check doesn't offer is
 * refused. A right answer moves the seat on; a wrong one shows how many tries are left.
 */
export async function submitCheck(
  db: Database,
  seatId: string,
  stageKey: string,
  option: string,
  tryNumber: number,
  who?: string,
): Promise<{ ok: boolean }> {
  return inWorld(
    db,
    seatId,
    async (tx, place, stage) => {
      if (stage?.key !== stageKey || stage.step !== "check") return { ok: true };
      if (!stage.options.some((offered) => offered.key === option)) return { ok: false };
      const tried = await triesAt(tx, seatId, stageKey);
      if (tried.length >= stage.tries || tried.some((before) => before.correct)) {
        return { ok: true };
      }
      // A second press of a try already answered, or one from a screen that's out of date.
      if (tryNumber !== tried.length + 1) return { ok: true };

      const state = stateOf(place, stage);
      const correct = stage.answers[state] === option;
      await tx
        .insert(checkTries)
        .values({ seatId, stageKey, try: tryNumber, option, correct, state });
      await recordEvent(tx, {
        type: "check.tried",
        worldId: place.worldId,
        seatId,
        payload: { stage: stageKey, try: tryNumber, option, correct },
      });
      if (correct) {
        await moveOn(tx, place, stage);
      } else {
        // The seat stays on the check, but what it's shown has changed.
        await tx
          .update(seats)
          .set({ flowVersion: sql`${seats.flowVersion} + 1` })
          .where(eq(seats.id, seatId));
        await announce(tx, { kind: "flow", worldId: place.worldId, seatId });
      }
      return { ok: true };
    },
    who,
  );
}
