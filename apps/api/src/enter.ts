import type { StudyDefinition, Template, Theme } from "@eutropia/core";
import {
  type Database,
  hashToken,
  isBlocked,
  launches,
  newToken,
  participants,
  readDefinition,
  recordEvent,
  seatLinks,
  seats,
  sessions,
  studies,
  type Transaction,
  worlds,
} from "@eutropia/db";
import { isRecruitId } from "@eutropia/recruit";
import { and, eq, ne } from "drizzle-orm";
import { putOnAlone } from "./flow/person.ts";

export interface Entered {
  session: string;
  /** The key of the seat they hold. Null until they've been matched. */
  seat: string | null;
  title: string;
  /** The study's one colour. */
  accent: string;
  /** How the app looks (ADR 38): its template, and light or dark or the device's setting. */
  template: Template;
  theme: Theme;
  /** True if this is a session they already had, not a new one. */
  resumed: boolean;
  /** The code of the launch they came by, or null if they came by a seat's own link. */
  study: string | null;
}

/** What Prolific puts in a study's link for each person. */
export interface FromProlific {
  pid: string;
  study?: string | undefined;
  session?: string | undefined;
}

/** What someone brings to a study's link. */
export interface Arrival {
  /** The session their browser kept, if it kept one. */
  session?: string | undefined;
  prolific?: FromProlific | undefined;
}

/** The seat someone holds and its world, or nulls for someone who hasn't been matched. */
interface Held {
  seatId: string | null;
  worldId: string | null;
}

/** A new session for a participant. Returns its token. */
async function startSession(tx: Transaction, participantId: string, held: Held): Promise<string> {
  const session = newToken();
  const [made] = await tx
    .insert(sessions)
    .values({ participantId, tokenHash: hashToken(session) })
    .returning({ id: sessions.id });
  if (!made) throw new Error("The session wasn't saved.");
  await recordEvent(tx, {
    type: "session.started",
    worldId: held.worldId,
    seatId: held.seatId,
    participantId,
    payload: { sessionId: made.id, participantId },
  });
  return session;
}

const named = (value: string | undefined) => (value && isRecruitId(value) ? value : null);

/** What's kept of what Prolific put in the link. */
function fromProlific(prolific?: FromProlific) {
  if (!prolific) return {};
  return {
    source: "prolific",
    externalId: prolific.pid,
    // Prolific's own names are kept only if they look like names. They identify nobody here,
    // so one that doesn't is dropped, not a reason to turn a person away.
    externalStudyId: named(prolific.study),
    externalSessionId: named(prolific.session),
  };
}

/**
 * Makes a person in a seat, by the seat's own testing link, and a session for them. Returns the
 * session's token.
 */
async function seatSomeone(
  tx: Transaction,
  seat: { seatId: string; worldId: string },
): Promise<string> {
  const [participant] = await tx
    .insert(participants)
    .values({ launchId: null, seatId: seat.seatId })
    .returning({ id: participants.id });
  if (!participant) throw new Error("The participant wasn't saved.");
  return startSession(tx, participant.id, seat);
}

/**
 * New arrivals on this copy of the server are let in one at a time, and so are matches. Each one that waits in the
 * database for a launch's lock holds one of this copy's few connections while it waits, so a
 * burst of people arriving together would leave none for messages, and chat would stall for
 * everyone here until they were all seated. Waiting here instead costs nothing. Other copies
 * still take their turn through the lock.
 */
let lastArrival: Promise<unknown> = Promise.resolve();
export function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const mine = lastArrival.then(run, run);
  lastArrival = mine.catch(() => {});
  return mine;
}

const shown = (study: StudyDefinition) => ({
  title: study.title,
  accent: study.platform.accent,
  template: study.platform.template,
  theme: study.platform.theme ?? "light",
});

/**
 * Swaps a seat's own link for a session. This is the door for testing: a link can be used more
 * than once, and each use is a new participant. Returns null for a link that doesn't exist.
 */
export async function enter(db: Database, link: string): Promise<Entered | null> {
  const [seat] = await db
    .select({
      seatId: seats.id,
      key: seats.key,
      worldId: seats.worldId,
      versionId: worlds.studyVersionId,
    })
    .from(seatLinks)
    .innerJoin(seats, eq(seats.id, seatLinks.seatId))
    .innerJoin(worlds, eq(worlds.id, seats.worldId))
    .where(eq(seatLinks.tokenHash, hashToken(link)));
  if (!seat) return null;
  const study = await readDefinition(db, seat.versionId);

  const session = await db.transaction((tx) => seatSomeone(tx, seat));
  return { session, seat: seat.key, ...shown(study), resumed: false, study: null };
}

/** The person of a launch with this Prolific id, and the seat they hold, if they have one. */
async function knownById(db: Database | Transaction, launchId: string, pid: string) {
  const [known] = await db
    .select({
      participantId: participants.id,
      seatId: seats.id,
      worldId: seats.worldId,
      key: seats.key,
    })
    .from(participants)
    .leftJoin(seats, eq(seats.id, participants.seatId))
    .where(
      and(
        eq(participants.launchId, launchId),
        eq(participants.source, "prolific"),
        eq(participants.externalId, pid),
      ),
    );
  return known ?? null;
}

/**
 * Lets someone in by a study's link. Someone already in this launch gets back the place they
 * had, whether or not the launch is still open. Anyone else becomes a new participant, on the
 * study's first stage, with no seat: seats come from being matched in the lobby.
 *
 * Who someone is depends on the study. If it takes its people from Prolific, they're their
 * Prolific id: the same id is the same person from any browser, and a session the browser kept
 * counts only if it belongs to that id. An id that's blocked, or that took part in an earlier
 * launch of the study, isn't let in. If the study doesn't recruit, they're whoever holds the
 * session the browser kept, and an id is ignored.
 *
 * Returns null for a code that isn't a launch's, "closed" for one that's stopped, "no-id" when
 * the study needs an id and there's none, and "not-eligible" for someone who's turned away.
 */
export async function enterStudy(
  db: Database,
  code: string,
  from: Arrival = {},
): Promise<Entered | "closed" | "no-id" | "not-eligible" | null> {
  const [launch] = await db.select().from(launches).where(eq(launches.code, code));
  if (!launch) return null;
  const study = await readDefinition(db, launch.versionId);
  // Simulated players come from no recruiter, so a simulated launch asks for no id.
  const recruits = Boolean(study.recruit) && !launch.simulated;
  const prolific = recruits ? from.prolific : undefined;
  if (recruits && (!prolific || !isRecruitId(prolific.pid))) return "no-id";

  const entered = (session: string, seat: string | null, resumed: boolean): Entered => ({
    session,
    seat,
    ...shown(study),
    resumed,
    study: code,
  });

  if (from.session) {
    const [had] = await db
      .select({ key: seats.key, externalId: participants.externalId })
      .from(sessions)
      .innerJoin(participants, eq(participants.id, sessions.participantId))
      .leftJoin(seats, eq(seats.id, participants.seatId))
      .where(
        and(eq(sessions.tokenHash, hashToken(from.session)), eq(participants.launchId, launch.id)),
      );
    // With two people on one computer, the id in the address says which of them this is.
    if (had && (!prolific || had.externalId === prolific.pid)) {
      return entered(from.session, had.key, true);
    }
  }
  if (prolific) {
    const known = await knownById(db, launch.id, prolific.pid);
    if (known) {
      const session = await db.transaction((tx) => startSession(tx, known.participantId, known));
      return entered(session, known.key, true);
    }
  }

  return inTurn(() =>
    db.transaction(async (tx) => {
      // Everyone new to this launch waits here in turn, which is what stops one id becoming two
      // people, and anyone slipping in as it closes.
      const [locked] = await tx
        .select({ closedAt: launches.closedAt })
        .from(launches)
        .where(eq(launches.id, launch.id))
        .for("update");
      if (!locked) throw new Error(`There's no launch ${launch.id}.`);

      if (prolific) {
        // The same id may have been let in while this one waited.
        const known = await knownById(tx, launch.id, prolific.pid);
        if (known) {
          return entered(await startSession(tx, known.participantId, known), known.key, true);
        }
      }
      if (locked.closedAt) return "closed";
      if (prolific) {
        const reason = await refusal(tx, launch, prolific.pid);
        if (reason) {
          await recordEvent(tx, {
            type: "entry.refused",
            payload: { launchId: launch.id, reason, externalId: prolific.pid },
          });
          return "not-eligible";
        }
      }

      const [first] = study.flow;
      if (!first) throw new Error(`The study ${study.name} has no stages.`);
      const [participant] = await tx
        .insert(participants)
        .values({
          launchId: launch.id,
          ...(launch.simulated ? { source: "simulated" } : fromProlific(prolific)),
        })
        .returning({ id: participants.id });
      if (!participant) throw new Error("The participant wasn't saved.");
      const session = await startSession(tx, participant.id, { seatId: null, worldId: null });
      await putOnAlone(tx, participant.id, first, false);
      return entered(session, null, false);
    }),
  );
}

/** Why someone new with this id can't take part in a launch, or null if they can. */
async function refusal(
  tx: Transaction,
  launch: { id: string; studyId: string },
  pid: string,
): Promise<"blocked" | "taken-part" | null> {
  const [study] = await tx
    .select({ teamId: studies.teamId })
    .from(studies)
    .where(eq(studies.id, launch.studyId));
  if (!study) throw new Error(`There's no study ${launch.studyId}.`);
  const who = { teamId: study.teamId, studyId: launch.studyId, source: "prolific" as const };
  if (await isBlocked(tx, { ...who, externalId: pid })) return "blocked";

  // Once for each study: someone from an earlier launch of it has already taken part.
  const [before] = await tx
    .select({ id: participants.id })
    .from(participants)
    .innerJoin(launches, eq(launches.id, participants.launchId))
    .where(
      and(
        eq(launches.studyId, launch.studyId),
        ne(launches.id, launch.id),
        eq(participants.source, "prolific"),
        eq(participants.externalId, pid),
      ),
    )
    .limit(1);
  return before ? "taken-part" : null;
}

export interface SessionSeat {
  sessionId: string;
  participantId: string;
  /** The launch they came by. Null for someone who came by a seat's testing link. */
  launchId: string | null;
  /** Their seat, its world and its key. All null until they're matched. */
  seatId: string | null;
  worldId: string | null;
  key: string | null;
}

/** Whose session a token is, or null if it isn't one. */
export async function findSession(db: Database, token: string): Promise<SessionSeat | null> {
  const [found] = await db
    .select({
      sessionId: sessions.id,
      participantId: participants.id,
      launchId: participants.launchId,
      seatId: seats.id,
      worldId: seats.worldId,
      key: seats.key,
    })
    .from(sessions)
    .innerJoin(participants, eq(participants.id, sessions.participantId))
    .leftJoin(seats, eq(seats.id, participants.seatId))
    .where(eq(sessions.tokenHash, hashToken(token)));
  return found ?? null;
}
