import type { Flow, FlowView, Stage } from "@eutropia/core";
import { activityRuns, type Database, participants, seats } from "@eutropia/db";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { type Place, placeOf } from "../place.ts";

/** What an activity's run says about now, for one seat. */
export interface RunNow {
  /** When it ends, or null if it stays open. */
  endsAt: Date | null;
}

/** What's known about the person in a seat that changes what they're shown. */
export interface Person {
  /** Their id from the recruiter, if the study recruits. */
  externalId: string | null;
}

/** The person a launch put in this seat. Null for a seat only reached by its testing link. */
async function personIn(db: Database, seatId: string): Promise<Person | null> {
  const [person] = await db
    .select({ externalId: participants.externalId })
    .from(participants)
    .where(and(eq(participants.seatId, seatId), isNotNull(participants.launchId)));
  return person ?? null;
}

/**
 * What a seat on this stage should be shown. `run` is the activity's run, if the stage is an
 * activity that has started.
 */
export function viewOf(
  place: Place,
  stage: Stage,
  run: RunNow | null = null,
  who: Person | null = null,
): FlowView {
  const { flow } = place.study;
  const at = { key: stage.key, step: flow.indexOf(stage) + 1, of: flow.length };
  switch (stage.step) {
    case "page":
      return { ...at, kind: "page", blocks: stage.blocks, button: stage.button };
    case "questions":
      return { ...at, kind: "questions", title: stage.title, questions: stage.questions };
    case "activity":
      // Not started: this seat is waiting for the others to arrive.
      if (!run) return { ...at, kind: "waiting" };
      return {
        ...at,
        kind: "activity",
        channel: stage.channel,
        // A seat with the timer off is never told when the end is. It still ends for them.
        endsAt: place.features.timer && run.endsAt ? run.endsAt.toISOString() : null,
      };
    case "link":
      return {
        ...at,
        kind: "link",
        blocks: stage.blocks,
        button: stage.button,
        // The ids let the survey's answers be joined to this study's data.
        url: stage.url
          .replaceAll("{seat}", place.seatId)
          .replaceAll("{world}", place.worldId)
          .replaceAll("{externalId}", encodeURIComponent(who?.externalId ?? "")),
      };
    case "end":
      return { ...at, kind: "end", blocks: stage.blocks };
  }
}

/** A seat's place in the flow, with the database's time when it was read. */
export async function flowView(db: Database, seatId: string): Promise<Flow> {
  const place = await placeOf(db, seatId);
  const [seat] = await db
    .select({
      stageKey: seats.stageKey,
      version: seats.flowVersion,
      now: sql<string>`to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
    })
    .from(seats)
    .where(eq(seats.id, seatId));
  const stage = place.study.flow.find((candidate) => candidate.key === seat?.stageKey);
  if (!seat || !stage) throw new Error(`The seat ${seatId} isn't on a stage of its study.`);
  let run: RunNow | null = null;
  if (stage.step === "activity") {
    const [found] = await db
      .select({ endsAt: activityRuns.endsAt })
      .from(activityRuns)
      .where(and(eq(activityRuns.worldId, place.worldId), eq(activityRuns.stageKey, stage.key)));
    run = found ?? null;
  }
  const who = stage.step === "link" ? await personIn(db, seatId) : null;
  return { version: seat.version, now: seat.now, view: viewOf(place, stage, run, who) };
}
