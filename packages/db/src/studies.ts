import { createHash, randomBytes } from "node:crypto";
import { definitionSchema, type StudyDefinition } from "@eutropia/core";
import { desc, eq, max } from "drizzle-orm";
import type { Database } from "./client.ts";
import { recordEvent } from "./events.ts";
import { channels, seatLinks, seats, studies, studyVersions, worlds } from "./schema.ts";

/** Tokens are kept only as hashes, so reading the database doesn't let anyone in. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A token long enough that guessing one isn't possible. */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Freezes a study as a new version. Earlier versions stay as they were. */
export async function importStudy(
  db: Database,
  study: StudyDefinition,
): Promise<{ studyId: string; versionId: string; number: number }> {
  return db.transaction(async (tx) => {
    await tx.insert(studies).values({ name: study.name }).onConflictDoNothing();
    // Locking the study's row means two imports at once can't both take the same number.
    const [found] = await tx
      .select()
      .from(studies)
      .where(eq(studies.name, study.name))
      .for("update");
    if (!found) throw new Error(`Couldn't find or make the study ${study.name}.`);

    const [latest] = await tx
      .select({ number: max(studyVersions.number) })
      .from(studyVersions)
      .where(eq(studyVersions.studyId, found.id));
    const number = (latest?.number ?? 0) + 1;

    const [version] = await tx
      .insert(studyVersions)
      .values({ studyId: found.id, number, definition: study })
      .returning({ id: studyVersions.id });
    if (!version) throw new Error("The version wasn't saved.");

    const result = { studyId: found.id, versionId: version.id, number };
    await recordEvent(tx, { type: "study.imported", payload: result });
    return result;
  });
}

/** Reads a frozen version back, checked again in case the shape has changed since it was saved. */
export async function readDefinition(db: Database, versionId: string): Promise<StudyDefinition> {
  const [version] = await db.select().from(studyVersions).where(eq(studyVersions.id, versionId));
  if (!version) throw new Error(`There's no study version ${versionId}.`);
  return definitionSchema.parse(version.definition);
}

/**
 * Makes one world of a study version: its seats, its channels, and a link for each seat.
 * The tokens are returned here and nowhere else.
 */
export async function createWorld(
  db: Database,
  versionId: string,
): Promise<{ worldId: string; seats: { seatId: string; role: string; token: string }[] }> {
  const study = await readDefinition(db, versionId);

  return db.transaction(async (tx) => {
    const [world] = await tx
      .insert(worlds)
      .values({ studyVersionId: versionId })
      .returning({ id: worlds.id });
    if (!world) throw new Error("The world wasn't saved.");

    await tx
      .insert(channels)
      .values(study.channels.map((channel) => ({ worldId: world.id, key: channel.key })));
    const made = await tx
      .insert(seats)
      .values(study.seats.map((seat) => ({ worldId: world.id, role: seat.role })))
      .returning({ seatId: seats.id, role: seats.role });

    const withTokens = made.map((seat) => ({ ...seat, token: newToken() }));
    await tx
      .insert(seatLinks)
      .values(
        withTokens.map((seat) => ({ seatId: seat.seatId, tokenHash: hashToken(seat.token) })),
      );

    await recordEvent(tx, {
      type: "world.created",
      worldId: world.id,
      payload: { versionId, seats: made.length },
    });
    return { worldId: world.id, seats: withTokens };
  });
}

/** The newest version of a study, by the study's name. Null if it has never been imported. */
export async function latestVersion(
  db: Database,
  name: string,
): Promise<{ versionId: string; number: number } | null> {
  const [version] = await db
    .select({ versionId: studyVersions.id, number: studyVersions.number })
    .from(studyVersions)
    .innerJoin(studies, eq(studies.id, studyVersions.studyId))
    .where(eq(studies.name, name))
    .orderBy(desc(studyVersions.number))
    .limit(1);
  return version ?? null;
}
