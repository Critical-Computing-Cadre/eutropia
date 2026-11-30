// Started from Truman 3 (apps/api/src/admin/session.ts). Copyright (c) 2026 Dominic DiFranzo, MIT
// license. Personal access tokens are left out until there's an agent to use one.
import { type Database, hashToken, newToken, researcherSessions, researchers } from "@eutropia/db";
import { and, eq, gt, sql } from "drizzle-orm";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";

/** A researcher's cookie. Participants never get one: their session travels with the socket. */
export const RESEARCHER_COOKIE = "researcher_session";

export const RESEARCHER_SESSION_DAYS = 14;

/** Signs a researcher in. The token is returned here and nowhere else. */
export async function createResearcherSession(
  db: Database,
  researcherId: string,
): Promise<{ token: string; expiresAt: Date }> {
  const token = newToken();
  const [made] = await db
    .insert(researcherSessions)
    .values({
      tokenHash: hashToken(token),
      researcherId,
      // The database's clock, as for everything else that's compared later.
      expiresAt: sql`now() + make_interval(days => ${RESEARCHER_SESSION_DAYS})`,
    })
    .returning({ expiresAt: researcherSessions.expiresAt });
  if (!made) throw new Error("The session wasn't saved.");
  return { token, expiresAt: made.expiresAt };
}

export interface Researcher {
  id: string;
  email: string;
  name: string;
  operator: boolean;
}

/** The signed-in researcher for a request, from their cookie, or null. */
export async function researcherFromRequest(c: Context, db: Database): Promise<Researcher | null> {
  const token = getCookie(c, RESEARCHER_COOKIE);
  if (!token) return null;
  const [row] = await db
    .select({
      id: researchers.id,
      email: researchers.email,
      name: researchers.name,
      operator: researchers.operator,
    })
    .from(researcherSessions)
    .innerJoin(researchers, eq(researchers.id, researcherSessions.researcherId))
    .where(
      and(
        eq(researcherSessions.tokenHash, hashToken(token)),
        gt(researcherSessions.expiresAt, sql`now()`),
      ),
    );
  return row ?? null;
}
