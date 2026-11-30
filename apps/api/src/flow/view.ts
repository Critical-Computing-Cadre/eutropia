import {
  countedStages,
  type Ending,
  type Flow,
  type FlowView,
  type PageBlock,
  type Stage,
} from "@eutropia/core";
import { activityRuns, type Database, launches, participants, seats } from "@eutropia/db";
import { completionUrl, PROLIFIC_COMPLETE_URL } from "@eutropia/recruit";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { type Place, placeOf } from "../place.ts";

/** What an activity's run says about now, for one seat. */
export interface RunNow {
  /** When it ends, or null if it stays open. */
  endsAt: Date | null;
}

/** What's known about the person being shown a seat's place that changes what they see. */
export interface Person {
  /** Their id from the recruiter, if the study recruits. */
  externalId: string | null;
  /** How their part in the study ended, if it has. */
  ending: Ending | null;
  /** Their launch's completion codes. Null if no launch put them in the seat. */
  codes: Partial<Record<Ending, string>> | null;
}

export interface ViewOptions {
  /** Whose view it is. Without it, the person a launch put in the seat. */
  participantId?: string | undefined;
  /** Where a completion code is handed to the recruiter. */
  completeUrl?: string | undefined;
}

/** One person: the one asked for, or the one a launch put in this seat. */
async function personFor(
  db: Database,
  seatId: string,
  participantId?: string,
): Promise<Person | null> {
  const [person] = await db
    .select({
      externalId: participants.externalId,
      ending: participants.ending,
      codes: launches.codes,
    })
    .from(participants)
    .leftJoin(launches, eq(launches.id, participants.launchId))
    .where(
      participantId
        ? eq(participants.id, participantId)
        : and(eq(participants.seatId, seatId), isNotNull(participants.launchId)),
    );
  return person ?? null;
}

const SAID_NO: PageBlock[] = [
  { kind: "paragraph", spans: [{ text: "You chose not to take part." }] },
];

/**
 * The code for the way someone's part ended, and where it's handed over. This is the only place
 * a code leaves the server, and it's given only for the ending the person actually had.
 */
function completionFor(who: Person | null, ending: Ending, completeUrl: string) {
  const code = who?.ending === ending ? who.codes?.[ending] : undefined;
  return code ? { code, url: completionUrl(completeUrl, code) } : null;
}

/**
 * What someone on this stage should be shown. `run` is the activity's run, if the stage is an
 * activity that has started. `who` is the person, if their being who they are changes anything.
 */
export function viewOf(
  place: Place,
  stage: Stage,
  run: RunNow | null = null,
  who: Person | null = null,
  completeUrl: string = PROLIFIC_COMPLETE_URL,
): FlowView {
  const counted = countedStages(place.study);
  const at = { key: stage.key, step: counted.indexOf(stage) + 1, of: counted.length };
  if (who?.ending && who.ending !== "finished") {
    // Their part ended before the end stage, so that's all they're shown, wherever the seat is.
    const completion = completionFor(who, who.ending, completeUrl);
    return {
      ...at,
      kind: "end",
      blocks: place.study.endings?.[who.ending]?.blocks ?? SAID_NO,
      ending: who.ending,
      completion,
      // No code for this ending in a study that recruits: they hand the submission back.
      returnSubmission: !completion && who.codes !== null && place.study.recruit !== undefined,
    };
  }
  switch (stage.step) {
    case "page":
      return {
        ...at,
        kind: "page",
        blocks: stage.blocks,
        button: stage.button,
        decline: stage.decline ?? null,
      };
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
    case "lobby":
      // People are matched out of the lobby into a seat, on the stage after it.
      throw new Error(`The seat ${place.seatId} is on the lobby, where no seat ever is.`);
    case "end":
      return {
        ...at,
        kind: "end",
        blocks: stage.blocks,
        ending: "finished",
        completion: completionFor(who, "finished", completeUrl),
        returnSubmission: false,
      };
  }
}

/** A seat's place in the flow, with the database's time when it was read. */
export async function flowView(
  db: Database,
  seatId: string,
  options: ViewOptions = {},
): Promise<Flow> {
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
  const who = await personFor(db, seatId, options.participantId);
  const view = viewOf(place, stage, run, who, options.completeUrl);
  return { version: seat.version, now: seat.now, view };
}
