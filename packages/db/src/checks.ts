import { count, eq, inArray, sql } from "drizzle-orm";
import type { Database, Transaction } from "./client.ts";
import { checkTries, seats, worlds } from "./schema.ts";
import { readDefinition } from "./studies.ts";

/**
 * The worlds where some seat has had as many tries at a check as it allows, and got none right.
 * Each world's limit is from its own frozen study version, which is read once for each version.
 */
export async function flaggedWorlds(
  db: Database | Transaction,
  worldIds: string[],
): Promise<Set<string>> {
  if (worldIds.length === 0) return new Set();
  const rows = await db
    .select({
      worldId: seats.worldId,
      versionId: worlds.studyVersionId,
      stage: checkTries.stageKey,
      tries: count(),
      right: sql<number>`count(*) filter (where ${checkTries.correct})`.mapWith(Number),
    })
    .from(checkTries)
    .innerJoin(seats, eq(seats.id, checkTries.seatId))
    .innerJoin(worlds, eq(worlds.id, seats.worldId))
    .where(inArray(seats.worldId, worldIds))
    .groupBy(seats.id, seats.worldId, worlds.studyVersionId, checkTries.stageKey);

  const limits = new Map<string, Map<string, number>>();
  for (const versionId of new Set(rows.map((row) => row.versionId))) {
    const study = await readDefinition(db, versionId);
    const stages = new Map<string, number>();
    for (const stage of study.flow) if (stage.step === "check") stages.set(stage.key, stage.tries);
    limits.set(versionId, stages);
  }

  const flagged = new Set<string>();
  for (const row of rows) {
    const allowed = limits.get(row.versionId)?.get(row.stage);
    if (allowed !== undefined && row.tries >= allowed && row.right === 0) flagged.add(row.worldId);
  }
  return flagged;
}
