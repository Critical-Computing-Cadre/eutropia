import {
  countedStages,
  type Ending,
  eventPayloadSchemas,
  type Flow,
  type FlowView,
  type PageBlock,
  type Question,
  resolvedText,
  type ShownQuestion,
  type Stage,
  type StudyDefinition,
  TOLD_KEY,
} from "@eutropia/core";
import { activityRuns, type Database, events, launches, participants, seats } from "@eutropia/db";
import { completionUrl, PROLIFIC_COMPLETE_URL, returnLink } from "@eutropia/recruit";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { partnerState } from "../dropouts.ts";
import { featuresAt, type Place, placeOf } from "../place.ts";
import { groupOf, imageUrl, linksOf, previewOf, scriptAt } from "../scripts.ts";
import { waitingLine } from "../windows.ts";
import { afterLobby } from "./advance.ts";
import { checkParts, stateOf, type Try, triesAt } from "./checks.ts";
import { heldFor } from "./holds.ts";
import { studyOfLaunch } from "./person.ts";
import {
  isRound,
  type RoundNow,
  roundAfter,
  roundNumbered,
  roundOf,
  roundParts,
  scoreOf,
} from "./rounds.ts";

/**
 * Why a world has an AI in it: a seat the study gives to an AI, or the lobby's fallback, when an
 * AI took a seat meant for a person.
 */
async function whyAnAi(db: Database, place: Place): Promise<"seat" | "fallback"> {
  const ais = await db
    .select({ key: seats.key })
    .from(participants)
    .innerJoin(seats, eq(seats.id, participants.seatId))
    .where(and(eq(seats.worldId, place.worldId), isNotNull(participants.agent)));
  const inPeoplesSeats = ais.some(
    (ai) => !place.study.seats.find((seat) => seat.key === ai.key)?.agent,
  );
  return inPeoplesSeats ? "fallback" : "seat";
}

/** What an activity's run says about now, for one seat. */
export interface RunNow {
  /** When it ends, or null if it stays open. */
  endsAt: Date | null;
  /** The round's map and roles, when the activity is a round. */
  round?: RoundNow | null;
}

/** How the round a score stage scores went. */
export interface ScoreNow {
  reached: boolean;
  deviationPct: number | null;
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

/**
 * Questions as the app is sent them, each with one wording: the one for whether the round they
 * follow reached its goal, or, with no score to say, the one that claims nothing.
 */
function shown(questions: Question[], reached: boolean | null = null): ShownQuestion[] {
  return questions.map((question) => ({ ...question, text: resolvedText(question, reached) }));
}

/** What a seat's view is worked out from, besides its stage, that only some stages need. */
export interface Extras {
  /** For questions after a round's score: whether the round reached its goal. Null if unknown. */
  reached?: boolean | null;
  /** For a held stage: what was held for the seat there. */
  held?: HeldItem[];
  /** For a scripted round: the quick replies of the question waiting for this seat's answer. */
  quick?: { key: string; text: string }[];
}
type HeldItem = Extract<FlowView, { kind: "held" }>["items"][number];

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

/**
 * Where a stage is among the stages that count as steps. The lobby takes the next one's place.
 * Stages are found by key, since a stage may come from another parse of the study.
 */
function placeIn(study: StudyDefinition, stage: Stage) {
  const counted = countedStages(study);
  const at = study.flow.findIndex((candidate) => candidate.key === stage.key);
  if (at < 0) throw new Error(`The study ${study.name} has no stage ${stage.key}.`);
  const after = study.flow.slice(at).find((next) => next.step !== "lobby");
  const index = after
    ? counted.findIndex((candidate) => candidate.key === after.key)
    : counted.length - 1;
  return { key: stage.key, step: Math.max(index, 0) + 1, of: Math.max(counted.length, 1) };
}

/** The one line shown for an ending the study gives no page for. It never promises pay. */
const BUILT_IN: Record<Exclude<Ending, "finished">, string> = {
  declined: "You chose not to take part.",
  "no-partner": "We couldn't find you a partner, so the study ends here.",
  "partner-left": "Your partner left the study, so it can't go on.",
  left: "You left the study.",
  dropped: "You were away too long, and the study couldn't go on without you.",
};

/**
 * What someone is shown once their part has ended some way other than finishing, wherever they
 * were. Null for anyone else.
 */
function endedView(
  study: StudyDefinition,
  at: { key: string; step: number; of: number },
  who: Person | null,
  completeUrl: string,
): FlowView | null {
  if (!who?.ending || who.ending === "finished") return null;
  const completion = completionFor(study, who, who.ending, completeUrl);
  const line: PageBlock[] = [{ kind: "paragraph", spans: [{ text: BUILT_IN[who.ending] }] }];
  return {
    ...at,
    kind: "end",
    blocks: study.endings?.[who.ending]?.blocks ?? line,
    ending: who.ending,
    completion,
    // No code for this ending in a Prolific study: they hand the submission back. A panel's
    // study has no submission to hand back.
    returnSubmission: !completion && who.codes !== null && study.recruit?.from === "prolific",
  };
}

/** What someone with no seat is shown: a stage before the lobby, or the lobby. */
function soloView(
  study: StudyDefinition,
  stage: Stage,
  who: Person,
  waitingSince: string | null,
  now: string,
  completeUrl: string,
): FlowView {
  const at = placeIn(study, stage);
  const ended = endedView(study, at, who, completeUrl);
  if (ended) return ended;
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
      return { ...at, kind: "questions", title: stage.title, questions: shown(stage.questions) };
    case "lobby":
      return {
        ...at,
        kind: "lobby",
        since: waitingSince ?? now,
        waitSeconds: stage.waitSeconds,
        blocks: stage.blocks,
        endsAtLimit: stage.fallback !== "agent",
      };
    default:
      throw new Error(`Someone with no seat is on the stage ${stage.key}, which needs one.`);
  }
}

const utc = (column: unknown) =>
  sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/**
 * A person's place in the flow, wherever they are: their seat's place if they have one, and
 * their own if they don't. This is the view every connection is sent.
 */
export async function personView(
  db: Database,
  participantId: string,
  options: { completeUrl?: string | undefined } = {},
): Promise<Flow> {
  const [person] = await db
    .select({
      seatId: participants.seatId,
      launchId: participants.launchId,
      stageKey: participants.stageKey,
      version: participants.flowVersion,
      externalId: participants.externalId,
      ending: participants.ending,
      codes: launches.codes,
      waitingSince: utc(participants.waitingSince),
      now: utc(sql`clock_timestamp()`),
    })
    .from(participants)
    .leftJoin(launches, eq(launches.id, participants.launchId))
    .where(eq(participants.id, participantId));
  if (!person) throw new Error(`There's no participant ${participantId}.`);
  if (person.seatId) return flowView(db, person.seatId, { ...options, participantId });
  if (!person.launchId)
    throw new Error(`The participant ${participantId} has no seat and no launch.`);

  const study = await studyOfLaunch(db, person.launchId);
  const stage = study.flow.find((candidate) => candidate.key === person.stageKey);
  if (!stage) throw new Error(`The participant ${participantId} isn't on a stage of the study.`);
  const view = soloView(
    study,
    stage,
    person,
    person.waitingSince,
    person.now,
    options.completeUrl ?? PROLIFIC_COMPLETE_URL,
  );
  return {
    version: person.version,
    now: person.now,
    view,
    partner: { state: "here" },
    notice: null,
  };
}

/**
 * Where someone is sent back to the recruiter for the way their part ended: with Prolific's code
 * for it, or to the panel's return link for it, with their id (ADR 40). This is the only place
 * either leaves the server, and it's given only for the ending the person actually had.
 */
function completionFor(
  study: StudyDefinition,
  who: Person | null,
  ending: Ending,
  completeUrl: string,
): { code: string | null; url: string } | null {
  if (who?.ending !== ending) return null;
  if (study.recruit?.from === "link") {
    const link = study.recruit.links[ending];
    return link && who.externalId ? { code: null, url: returnLink(link, who.externalId) } : null;
  }
  const code = who.codes?.[ending];
  return code ? { code, url: completionUrl(completeUrl, code) } : null;
}

/**
 * What someone on this stage should be shown. `run` is the activity's run, if the stage is an
 * activity that has started. `who` is the person, if their being who they are changes anything.
 * `tries` are the seat's tries at the stage, if it's a check.
 */
export function viewOf(
  place: Place,
  stage: Stage,
  run: RunNow | null = null,
  who: Person | null = null,
  completeUrl: string = PROLIFIC_COMPLETE_URL,
  score: ScoreNow | null = null,
  tries: Try[] = [],
  extras: Extras = {},
): FlowView {
  const at = placeIn(place.study, stage);
  const ended = endedView(place.study, at, who, completeUrl);
  if (ended) return ended;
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
      return {
        ...at,
        kind: "questions",
        title: stage.title,
        questions: shown(stage.questions, extras.reached ?? null),
      };
    case "activity": {
      const script = scriptAt(place, stage);
      // A round with a script waits on the chat list until its person opens the group.
      if (!run && script) {
        const { name, avatarUrl } = groupOf(place, script);
        return {
          ...at,
          kind: "chats",
          group: { name, avatarUrl, preview: previewOf(script), unread: script.unread },
          others: (place.study.chats ?? []).map((chat) => ({
            key: chat.key,
            name: chat.name,
            avatarUrl: imageUrl(place, chat.avatar),
            last: chat.last,
            time: chat.time ?? null,
          })),
        };
      }
      // Not started: this seat is waiting for the others to arrive.
      if (!run) return { ...at, kind: "waiting" };
      // A round can change what the seat sees.
      const features = featuresAt(place, place.key, stage);
      return {
        ...at,
        kind: "activity",
        channel: stage.channel,
        // A seat with the timer off is never told when the end is. It still ends for them.
        endsAt: features.timer && run.endsAt ? run.endsAt.toISOString() : null,
        features,
        group: script ? groupOf(place, script) : null,
        chats: script
          ? (place.study.chats ?? []).map((chat) => ({
              key: chat.key,
              name: chat.name,
              avatarUrl: imageUrl(place, chat.avatar),
              last: chat.last,
            }))
          : [],
        links: linksOf(place),
        quick: extras.quick ?? [],
        ...roundParts(place, stage, run.round ?? null),
      };
    }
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
        completion: completionFor(place.study, who, "finished", completeUrl),
        returnSubmission: false,
      };
    case "score":
      // The same for everyone in the world. Which map set it was is never shown.
      if (stage.round === undefined || !score) {
        throw new Error(`The seat ${place.seatId} is on ${stage.key}, which has no score.`);
      }
      return {
        ...at,
        kind: "score",
        round: stage.round,
        rounds: roundNumbered(place.study.flow, stage.round)?.round.of ?? stage.round,
        ...score,
      };
    case "telling": {
      // A page, about the state of the channel's next round for this world's cell. Only its
      // words are sent: never the state's key, its claims or its mediators.
      const state = place.study.channels.find((channel) => channel.key === stage.channel)?.states[
        stateOf(place, stage)
      ];
      const blocks = stage.announce ? state?.announcement : state?.telling;
      if (!blocks) throw new Error(`The telling ${stage.key} has nothing to say.`);
      return { ...at, kind: "page", blocks, button: stage.button, decline: null };
    }
    case "check":
      return { ...at, kind: "check", ...checkParts(place, stage, tries) };
    case "withdraw":
      return {
        ...at,
        kind: "withdraw",
        blocks: stage.blocks,
        keep: stage.keep,
        withdraw: stage.withdraw,
        confirm: stage.confirm,
      };
    case "held":
      return {
        ...at,
        kind: "held",
        title: stage.title,
        empty: stage.empty,
        items: extras.held ?? [],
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
  if (seat?.stageKey === TOLD_KEY) {
    const who = await personFor(db, seatId, options.participantId);
    const at = placeIn(place.study, afterLobby(place.study));
    const view: FlowView = endedView(
      place.study,
      at,
      who,
      options.completeUrl ?? PROLIFIC_COMPLETE_URL,
    ) ?? {
      ...at,
      key: TOLD_KEY,
      kind: "told",
      what: "partner-is-agent",
      why: await whyAnAi(db, place),
    };
    const partner = await partnerState(db, seatId, place.worldId, place.study);
    return { version: seat.version, now: seat.now, view, partner, notice: null };
  }
  const stage = place.study.flow.find((candidate) => candidate.key === seat?.stageKey);
  if (!seat || !stage) throw new Error(`The seat ${seatId} isn't on a stage of its study.`);
  let run: RunNow | null = null;
  if (stage.step === "activity") {
    const [found] = await db
      .select({ endsAt: activityRuns.endsAt })
      .from(activityRuns)
      .where(and(eq(activityRuns.worldId, place.worldId), eq(activityRuns.stageKey, stage.key)));
    run = found ?? null;
    // A round's role and map are read each time: they change from one round to the next.
    if (run && isRound(stage)) run.round = await roundOf(db, place.worldId, stage.key);
  }
  let score: ScoreNow | null = null;
  if (stage.step === "score" && stage.round !== undefined) {
    const scored = roundNumbered(place.study.flow, stage.round);
    if (scored) score = await scoreOf(db, place.worldId, scored.key);
  }
  const tries = stage.step === "check" ? await triesAt(db, seatId, stage.key) : [];
  const extras: Extras = {};
  // A question can be worded for how the round before it went: its score, as the score screen
  // reads it. Only a stage with such a question pays for looking.
  if (stage.step === "questions" && stage.questions.some((q) => typeof q.text !== "string")) {
    const round = roundAfter(place.study.flow, stage.key);
    extras.reached = round
      ? ((await scoreOf(db, place.worldId, round.key))?.reached ?? null)
      : null;
  }
  if (stage.step === "held") extras.held = await heldFor(db, place, stage.key);
  // A question waiting for this seat's answer shows its quick replies.
  const script = run ? scriptAt(place, stage) : null;
  if (script) {
    const line = await waitingLine(db, place.worldId, seatId, stage.key);
    extras.quick = line === null ? [] : (script.lines[line]?.window?.quick ?? []);
  }
  const who = await personFor(db, seatId, options.participantId);
  const view = viewOf(place, stage, run, who, options.completeUrl, score, tries, extras);
  const partner = await partnerState(db, seatId, place.worldId, place.study);
  // Someone whose part has ended some other way is shown that, and nothing about a move.
  const ended = who?.ending && who.ending !== "finished";
  const notice = ended ? null : await noticeAt(db, place, stage.key);
  return { version: seat.version, now: seat.now, view, partner, notice };
}

/**
 * Why a seat was sent on early to the stage it's on, if it was: read from the move that put it
 * there. Once it leaves that stage there's nothing to say. A report and a dropout are told apart
 * only as far as `chat-ended` and `partner-left`: everyone a report moves is told the chat ended,
 * so nobody learns they were reported.
 */
async function noticeAt(db: Database, place: Place, stageKey: string): Promise<Flow["notice"]> {
  const { others } = place.study.dropout;
  const targets = [typeof others === "object" ? others.goTo : null, place.study.reports?.goTo];
  // Only a stage a move can go to can have a notice, so no other view pays for looking.
  if (!targets.includes(stageKey)) return null;
  const [moved] = await db
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.worldId, place.worldId),
        eq(events.seatId, place.seatId),
        eq(events.type, "seat.moved"),
        sql`${events.payload}->>'to' = ${stageKey}`,
      ),
    )
    .orderBy(desc(events.id))
    .limit(1);
  if (!moved) return null;
  const { because } = eventPayloadSchemas["seat.moved"].parse(moved.payload);
  return because === "reported" ? "chat-ended" : "partner-left";
}
