import { isRecruitId } from "@eutropia/recruit";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { Database, Transaction } from "./client.ts";
import { blockedIds } from "./schema.ts";

/** Who gave an id: Prolific, or a panel by link (ADR 40). */
export type RecruitSource = "prolific" | "link";

interface Scope {
  teamId: string;
  /** One of the team's studies. Without it, all of them. */
  studyId?: string | undefined;
  source: RecruitSource;
}

const scoped = ({ teamId, studyId, source }: Scope) =>
  and(
    eq(blockedIds.teamId, teamId),
    studyId ? eq(blockedIds.studyId, studyId) : isNull(blockedIds.studyId),
    eq(blockedIds.source, source),
  );

/**
 * Keeps these ids out of one study, or of all a team's studies. An id that isn't one is refused
 * by name, and then none of the list is added.
 */
export async function blockIds(
  db: Database,
  request: Scope & { ids: string[]; note?: string | undefined },
): Promise<{ added: number; already: number }> {
  const ids = [...new Set(request.ids)];
  const bad = ids.find((id) => !isRecruitId(id));
  if (bad !== undefined) {
    throw new Error(`"${bad}" isn't an id: an id is 1 to 64 characters with no spaces.`);
  }
  if (ids.length === 0) return { added: 0, already: 0 };
  const added = await db
    .insert(blockedIds)
    .values(
      ids.map((externalId) => ({
        teamId: request.teamId,
        studyId: request.studyId ?? null,
        source: request.source,
        externalId,
        note: request.note ?? null,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: blockedIds.id });
  return { added: added.length, already: ids.length - added.length };
}

/** Takes ids off a study's list, or off the team's. Returns how many were on it. */
export async function unblockIds(
  db: Database,
  request: Scope & { ids: string[] },
): Promise<number> {
  if (request.ids.length === 0) return 0;
  const removed = await db
    .delete(blockedIds)
    .where(and(scoped(request), inArray(blockedIds.externalId, request.ids)))
    .returning({ id: blockedIds.id });
  return removed.length;
}

/** Whether an id is kept out of this study, by the study's own list or by its team's. */
export async function isBlocked(
  db: Database | Transaction,
  who: { teamId: string; studyId: string; source: RecruitSource; externalId: string },
): Promise<boolean> {
  const [found] = await db
    .select({ id: blockedIds.id })
    .from(blockedIds)
    .where(
      and(
        eq(blockedIds.teamId, who.teamId),
        or(isNull(blockedIds.studyId), eq(blockedIds.studyId, who.studyId)),
        eq(blockedIds.source, who.source),
        eq(blockedIds.externalId, who.externalId),
      ),
    )
    .limit(1);
  return found !== undefined;
}

/** How many ids from one source are on a study's own list, or on the team's. */
export function countBlocked(
  db: Database,
  teamId: string,
  studyId?: string,
  source: RecruitSource = "prolific",
): Promise<number> {
  return db.$count(blockedIds, scoped({ teamId, studyId, source }));
}
