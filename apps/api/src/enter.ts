import { cellAt, type StudyDefinition } from "@eutropia/core";
import {
  createWorld,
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
import { and, eq, isNull, ne, sql } from "drizzle-orm";

export interface Entered {
  session: string;
  /** The key of the seat they hold. */
  seat: string;
  title: string;
  /** The study's one colour. */
  accent: string;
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

interface TakenSeat {
  seatId: string;
  worldId: string;
}

/** A new session for someone who already has a seat. Returns its token. */
async function startSession(
  tx: Transaction,
  participantId: string,
  seat: TakenSeat,
): Promise<string> {
  const session = newToken();
  const [made] = await tx
    .insert(sessions)
    .values({ participantId, tokenHash: hashToken(session) })
    .returning({ id: sessions.id });
  if (!made) throw new Error("The session wasn't saved.");
  await recordEvent(tx, {
    type: "session.started",
    worldId: seat.worldId,
    seatId: seat.seatId,
    payload: { sessionId: made.id, participantId },
  });
  return session;
}

const named = (value: string | undefined) => (value && isRecruitId(value) ? value : null);

/** Makes a person in a seat, and a session for them. Returns the session's token. */
async function seatSomeone(
  tx: Transaction,
  seat: TakenSeat,
  launchId: string | null,
  prolific?: FromProlific,
): Promise<string> {
  const [participant] = await tx
    .insert(participants)
    .values({
      launchId,
      seatId: seat.seatId,
      ...(prolific
        ? {
            source: "prolific",
            externalId: prolific.pid,
            // Prolific's own names are kept only if they look like names. They identify nobody
            // here, so one that doesn't is dropped, not a reason to turn a person away.
            externalStudyId: named(prolific.study),
            externalSessionId: named(prolific.session),
          }
        : {}),
    })
    .returning({ id: participants.id });
  if (!participant) throw new Error("The participant wasn't saved.");
  const session = await startSession(tx, participant.id, seat);
  if (launchId) {
    await recordEvent(tx, {
      type: "seat.filled",
      worldId: seat.worldId,
      seatId: seat.seatId,
      payload: { participantId: participant.id },
    });
  }
  return session;
}

/**
 * New arrivals on this copy of the server are seated one at a time. Each one that waits in the
 * database for a launch's lock holds one of this copy's few connections while it waits, so a
 * burst of people arriving together would leave none for messages, and chat would stall for
 * everyone here until they were all seated. Waiting here instead costs nothing. Other copies
 * still take their turn through the lock.
 */
let lastArrival: Promise<unknown> = Promise.resolve();
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const mine = lastArrival.then(run, run);
  lastArrival = mine.catch(() => {});
  return mine;
}

const shown = (study: StudyDefinition) => ({ title: study.title, accent: study.platform.accent });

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

  const session = await db.transaction((tx) => seatSomeone(tx, seat, null));
  return { session, seat: seat.key, ...shown(study), resumed: false, study: null };
}

/** The person of a launch with this Prolific id, and the seat they hold. */
async function knownById(db: Database | Transaction, launchId: string, pid: string) {
  const [known] = await db
    .select({
      participantId: participants.id,
      seatId: seats.id,
      worldId: seats.worldId,
      key: seats.key,
    })
    .from(participants)
    .innerJoin(seats, eq(seats.id, participants.seatId))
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
 * Lets someone in by a study's link. Someone already in this launch gets the seat they had,
 * whether or not the launch is still open. Otherwise they're given the next seat: people are
 * seated in the order they arrive, and a new world is made, in the next cell, whenever the last
 * one is full. The lobby will replace this with real matching.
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
  const prolific = study.recruit ? from.prolific : undefined;
  if (study.recruit && (!prolific || !isRecruitId(prolific.pid))) return "no-id";

  const entered = (session: string, seat: string, resumed: boolean): Entered => ({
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
      .innerJoin(seats, eq(seats.id, participants.seatId))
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
      // Everyone entering this launch waits here in turn. That's what stops two people getting one
      // seat, two worlds being started when one would do, and one id becoming two people.
      const [locked] = await tx
        .select({ nextPosition: launches.nextPosition, closedAt: launches.closedAt })
        .from(launches)
        .where(eq(launches.id, launch.id))
        .for("update");
      if (!locked) throw new Error(`There's no launch ${launch.id}.`);

      if (prolific) {
        // The same id may have been seated while this one waited.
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

      // Worlds fill one at a time, so only the newest can have a seat left. That holds only while
      // this is the one place that makes a launch's worlds: anything else that made them (worlds
      // made ahead of time, say) would need this to look further back.
      const free =
        locked.nextPosition === 0
          ? []
          : await tx
              .select({ seatId: seats.id, key: seats.key, worldId: seats.worldId })
              .from(seats)
              .innerJoin(worlds, eq(worlds.id, seats.worldId))
              .leftJoin(participants, eq(participants.seatId, seats.id))
              .where(
                and(
                  eq(worlds.launchId, launch.id),
                  eq(worlds.position, locked.nextPosition - 1),
                  isNull(participants.id),
                ),
              );

      let candidates = free;
      if (candidates.length === 0) {
        const position = locked.nextPosition;
        await tx
          .update(launches)
          .set({ nextPosition: sql`${launches.nextPosition} + 1` })
          .where(eq(launches.id, launch.id));
        const world = await createWorld(tx, launch.versionId, {
          launchId: launch.id,
          position,
          cell: cellAt(study, launch.seed, position),
        });
        candidates = world.seats.map((seat) => ({ ...seat, worldId: world.worldId }));
      }

      // Seats are given in the order the study's file lists them.
      const order = study.seats.map((seat) => seat.key);
      const [seat] = candidates.toSorted((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
      if (!seat) throw new Error("A new world had no seats.");

      return entered(await seatSomeone(tx, seat, launch.id, prolific), seat.key, false);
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
  seatId: string;
  worldId: string;
  key: string;
}

/** Whose session a token is, or null if it isn't one. */
export async function findSession(db: Database, token: string): Promise<SessionSeat | null> {
  const [found] = await db
    .select({
      sessionId: sessions.id,
      participantId: participants.id,
      seatId: seats.id,
      worldId: seats.worldId,
      key: seats.key,
    })
    .from(sessions)
    .innerJoin(participants, eq(participants.id, sessions.participantId))
    .innerJoin(seats, eq(seats.id, participants.seatId))
    .where(eq(sessions.tokenHash, hashToken(token)));
  return found ?? null;
}
