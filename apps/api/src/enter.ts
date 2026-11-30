import { cellAt, type StudyDefinition } from "@eutropia/core";
import {
  createWorld,
  type Database,
  hashToken,
  launches,
  newToken,
  participants,
  readDefinition,
  recordEvent,
  seatLinks,
  seats,
  sessions,
  type Transaction,
  worlds,
} from "@eutropia/db";
import { and, eq, isNull, sql } from "drizzle-orm";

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

/** Makes a person in a seat, and a session for them. Returns the session's token. */
async function seatSomeone(
  tx: Transaction,
  seat: { seatId: string; worldId: string },
  launchId: string | null,
): Promise<string> {
  const session = newToken();
  const [participant] = await tx
    .insert(participants)
    .values({ launchId, seatId: seat.seatId })
    .returning({ id: participants.id });
  if (!participant) throw new Error("The participant wasn't saved.");
  const [made] = await tx
    .insert(sessions)
    .values({ participantId: participant.id, tokenHash: hashToken(session) })
    .returning({ id: sessions.id });
  if (!made) throw new Error("The session wasn't saved.");
  await recordEvent(tx, {
    type: "session.started",
    worldId: seat.worldId,
    seatId: seat.seatId,
    payload: { sessionId: made.id, participantId: participant.id },
  });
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

/**
 * Lets someone in by a study's link. If they bring a session from this launch, they get it back
 * with the seat they had, whether or not the launch is still open. Otherwise they're given the
 * next seat: people are seated in the order they arrive, and a new world is made, in the next
 * cell, whenever the last one is full. The lobby will replace this with real matching.
 *
 * Returns null for a code that isn't a launch's, and "closed" for one that's stopped.
 */
export async function enterStudy(
  db: Database,
  code: string,
  session?: string,
): Promise<Entered | "closed" | null> {
  const [launch] = await db.select().from(launches).where(eq(launches.code, code));
  if (!launch) return null;
  const study = await readDefinition(db, launch.versionId);

  if (session) {
    const [had] = await db
      .select({ key: seats.key })
      .from(sessions)
      .innerJoin(participants, eq(participants.id, sessions.participantId))
      .innerJoin(seats, eq(seats.id, participants.seatId))
      .where(and(eq(sessions.tokenHash, hashToken(session)), eq(participants.launchId, launch.id)));
    if (had) return { session, seat: had.key, ...shown(study), resumed: true, study: code };
  }

  return inTurn(() =>
    db.transaction(async (tx) => {
      // Everyone entering this launch waits here in turn. That's what stops two people getting one
      // seat, and two worlds being started when one would do.
      const [locked] = await tx
        .select({ nextPosition: launches.nextPosition, closedAt: launches.closedAt })
        .from(launches)
        .where(eq(launches.id, launch.id))
        .for("update");
      if (!locked) throw new Error(`There's no launch ${launch.id}.`);
      if (locked.closedAt) return "closed";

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

      const made = await seatSomeone(tx, seat, launch.id);
      return { session: made, seat: seat.key, ...shown(study), resumed: false, study: code };
    }),
  );
}

export interface SessionSeat {
  sessionId: string;
  seatId: string;
  worldId: string;
  key: string;
}

/** Whose session a token is, or null if it isn't one. */
export async function findSession(db: Database, token: string): Promise<SessionSeat | null> {
  const [found] = await db
    .select({
      sessionId: sessions.id,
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
