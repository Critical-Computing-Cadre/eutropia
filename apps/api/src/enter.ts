import {
  type Database,
  hashToken,
  newToken,
  participants,
  readDefinition,
  recordEvent,
  seatLinks,
  seats,
  sessions,
  worlds,
} from "@eutropia/db";
import { eq } from "drizzle-orm";

export interface Entered {
  session: string;
  role: string;
  title: string;
  /** The study's one colour. */
  accent: string;
}

/**
 * Swaps a link for a session. A link can be used more than once for now: it's a door for testing,
 * and each use is a new participant. Returns null for a link that doesn't exist.
 */
export async function enter(db: Database, link: string): Promise<Entered | null> {
  const [seat] = await db
    .select({
      seatId: seats.id,
      role: seats.role,
      worldId: seats.worldId,
      versionId: worlds.studyVersionId,
    })
    .from(seatLinks)
    .innerJoin(seats, eq(seats.id, seatLinks.seatId))
    .innerJoin(worlds, eq(worlds.id, seats.worldId))
    .where(eq(seatLinks.tokenHash, hashToken(link)));
  if (!seat) return null;
  const study = await readDefinition(db, seat.versionId);

  const session = newToken();
  await db.transaction(async (tx) => {
    const [participant] = await tx
      .insert(participants)
      .values({})
      .returning({ id: participants.id });
    if (!participant) throw new Error("The participant wasn't saved.");
    const [made] = await tx
      .insert(sessions)
      .values({ participantId: participant.id, seatId: seat.seatId, tokenHash: hashToken(session) })
      .returning({ id: sessions.id });
    if (!made) throw new Error("The session wasn't saved.");
    await recordEvent(tx, {
      type: "session.started",
      worldId: seat.worldId,
      seatId: seat.seatId,
      payload: { sessionId: made.id, participantId: participant.id },
    });
  });
  return { session, role: seat.role, title: study.title, accent: study.platform.accent };
}

export interface SessionSeat {
  sessionId: string;
  seatId: string;
  worldId: string;
  role: string;
}

/** Whose session a token is, or null if it isn't one. */
export async function findSession(db: Database, token: string): Promise<SessionSeat | null> {
  const [found] = await db
    .select({
      sessionId: sessions.id,
      seatId: seats.id,
      worldId: seats.worldId,
      role: seats.role,
    })
    .from(sessions)
    .innerJoin(seats, eq(seats.id, sessions.seatId))
    .where(eq(sessions.tokenHash, hashToken(token)));
  return found ?? null;
}
