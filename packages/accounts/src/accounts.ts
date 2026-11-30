// Started from Truman 3 (packages/accounts/src/accounts.ts). Copyright (c) 2026 Dominic DiFranzo,
// MIT license. What Truman 3's version knew about studies is removed: a team here doesn't adopt
// studies, and a role is asked for by team.
import {
  type Database,
  researcherSessions,
  researchers,
  type Transaction,
  teamMemberships,
  teams,
} from "@eutropia/db";
import { and, eq } from "drizzle-orm";
import { generatePassword, hashPassword } from "./passwords.ts";

export type TeamRole = "owner" | "editor" | "viewer";

const normalizeEmail = (email: string) => email.trim().toLowerCase();

async function createOrFindResearcher(
  db: Database | Transaction,
  { email, name }: { email: string; name: string },
): Promise<{ id: string; password: string | null }> {
  const normalized = normalizeEmail(email);
  const [existing] = await db.select().from(researchers).where(eq(researchers.email, normalized));
  if (existing) return { id: existing.id, password: null };

  const password = generatePassword();
  const [created] = await db
    .insert(researchers)
    .values({ email: normalized, name, passwordHash: await hashPassword(password) })
    .returning({ id: researchers.id });
  if (!created) throw new Error("The account wasn't created.");
  return { id: created.id, password };
}

/**
 * Creates a team and its first owner. A password comes back only for a new account, since it
 * can't be read later.
 */
export async function setUpTeam(
  db: Database,
  request: { teamName: string; slug: string; email: string; name: string },
): Promise<{ teamId: string; password: string | null }> {
  // All or nothing, so a slug that's taken doesn't leave an account behind.
  return db.transaction(async (tx) => {
    const [team] = await tx
      .insert(teams)
      .values({ name: request.teamName, slug: request.slug })
      .returning();
    if (!team) throw new Error("The team wasn't created.");

    const researcher = await createOrFindResearcher(tx, request);
    await tx
      .insert(teamMemberships)
      .values({ teamId: team.id, researcherId: researcher.id, role: "owner" });
    return { teamId: team.id, password: researcher.password };
  });
}

/** Adds someone to a team, creating their account if needed. Adding again changes their role. */
export async function addResearcherToTeam(
  db: Database,
  request: { teamSlug: string; email: string; name: string; role: TeamRole },
): Promise<{ status: "no-team" } | { status: "added"; password: string | null }> {
  const [team] = await db.select().from(teams).where(eq(teams.slug, request.teamSlug));
  if (!team) return { status: "no-team" };

  return db.transaction(async (tx) => {
    const researcher = await createOrFindResearcher(tx, request);
    await tx
      .insert(teamMemberships)
      .values({ teamId: team.id, researcherId: researcher.id, role: request.role })
      .onConflictDoUpdate({
        target: [teamMemberships.teamId, teamMemberships.researcherId],
        set: { role: request.role },
      });
    return { status: "added" as const, password: researcher.password };
  });
}

/** Sets a new password and signs them out everywhere. Returns null if there's no such account. */
export async function resetPassword(db: Database, email: string): Promise<string | null> {
  const password = generatePassword();
  const [updated] = await db
    .update(researchers)
    .set({ passwordHash: await hashPassword(password) })
    .where(eq(researchers.email, normalizeEmail(email)))
    .returning({ id: researchers.id });
  if (!updated) return null;

  await db.delete(researcherSessions).where(eq(researcherSessions.researcherId, updated.id));
  return password;
}

/** A researcher's role in a team, or null if they aren't on it. */
export async function roleInTeam(
  db: Database,
  researcherId: string,
  teamId: string,
): Promise<TeamRole | null> {
  const [row] = await db
    .select({ role: teamMemberships.role })
    .from(teamMemberships)
    .where(and(eq(teamMemberships.teamId, teamId), eq(teamMemberships.researcherId, researcherId)));
  return row?.role ?? null;
}

export function findResearcherByEmail(db: Database, email: string) {
  return db
    .select()
    .from(researchers)
    .where(eq(researchers.email, normalizeEmail(email)));
}

/**
 * The team a command means. With a slug, that team. With none, the only team there is, so a lab
 * on its own never has to name itself.
 */
export async function findTeam(
  db: Database,
  slug?: string,
): Promise<{ id: string; slug: string } | "none" | "several"> {
  const found = await db
    .select({ id: teams.id, slug: teams.slug })
    .from(teams)
    .where(slug ? eq(teams.slug, slug) : undefined)
    .limit(2);
  if (found.length > 1) return "several";
  return found[0] ?? "none";
}

/** Marks someone as looking after the whole installation. False if there's no account. */
export async function makeOperator(db: Database, email: string): Promise<boolean> {
  const [updated] = await db
    .update(researchers)
    .set({ operator: true })
    .where(eq(researchers.email, normalizeEmail(email)))
    .returning({ id: researchers.id });
  return Boolean(updated);
}
