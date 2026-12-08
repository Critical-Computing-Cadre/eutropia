import { createHash, randomBytes, randomInt } from "node:crypto";
import { type Cell, cells, definitionSchema, type StudyDefinition } from "@eutropia/core";
import { and, desc, eq, max } from "drizzle-orm";
import type { Database, Transaction } from "./client.ts";
import { recordEvent } from "./events.ts";
import { channels, media, seatLinks, seats, studies, studyVersions, worlds } from "./schema.ts";

/** Tokens are kept only as hashes, so reading the database doesn't let anyone in. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A token long enough that guessing one isn't possible. */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Freezes a study as a new version, for a team. Earlier versions stay as they were. */
export async function importStudy(
  db: Database,
  study: StudyDefinition,
  teamId: string,
  /** The bytes of each of the study's images, by key, as `loadStudy` read them. */
  images: Record<string, Uint8Array> = {},
): Promise<{ studyId: string; versionId: string; number: number }> {
  // Every image the version names comes with it, as it was when it was read.
  for (const [key, image] of Object.entries(study.media ?? {})) {
    const data = images[key];
    if (!data) throw new Error(`The image ${key} (${image.file}) wasn't given with the study.`);
    if (createHash("sha256").update(data).digest("hex") !== image.sha256) {
      throw new Error(`The image ${key} (${image.file}) changed after the study was read.`);
    }
  }
  return db.transaction(async (tx) => {
    await tx.insert(studies).values({ teamId, name: study.name }).onConflictDoNothing();
    // Locking the study's row means two imports at once can't both take the same number.
    const [found] = await tx
      .select()
      .from(studies)
      .where(and(eq(studies.teamId, teamId), eq(studies.name, study.name)))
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

    for (const [key, image] of Object.entries(study.media ?? {})) {
      await tx.insert(media).values({
        versionId: version.id,
        key,
        type: image.type,
        sha256: image.sha256,
        data: images[key] ?? new Uint8Array(),
      });
    }

    const result = { studyId: found.id, versionId: version.id, number };
    await recordEvent(tx, { type: "study.imported", payload: result });
    return result;
  });
}

/** Reads a frozen version back, checked again in case the shape has changed since it was saved. */
export async function readDefinition(
  db: Database | Transaction,
  versionId: string,
): Promise<StudyDefinition> {
  const [version] = await db.select().from(studyVersions).where(eq(studyVersions.id, versionId));
  if (!version) throw new Error(`There's no study version ${versionId}.`);
  return definitionSchema.parse(version.definition);
}

/**
 * Where a new world sits: in a launch at a position, in a launch in place of an incomplete world
 * (with no position of its own), or on its own. Either way it has a cell.
 */
export type WorldPlace =
  | { launchId: string; position: number; cell: Cell }
  | { launchId: string; position: null; replacesWorldId: string; cell: Cell }
  | { cell: Cell };

/**
 * Makes one world of a study version: its seats, its channels, and a link for each seat. A world
 * is made whole, with every seat, and people are put into the seats afterwards. With no place
 * given it gets the study's first cell. The tokens are returned here and nowhere else.
 */
export async function createWorld(
  db: Database | Transaction,
  versionId: string,
  place?: WorldPlace,
): Promise<{ worldId: string; seats: { seatId: string; key: string; token: string }[] }> {
  const study = await readDefinition(db, versionId);
  // The study's own cell with that key is what's stored, not the caller's copy of it, so a
  // world can never be labelled as one cell and behave as another.
  const all = cells(study);
  const cell = place ? all.find((known) => known.key === place.cell.key) : all[0];
  if (!cell) throw new Error(`The study ${study.name} has no cell called ${place?.cell.key}.`);
  const inLaunch = place && "launchId" in place ? place : null;

  // With roles, one seat is drawn to take the first of them.
  const firstSeat =
    study.roles.length > 0 ? (study.seats[randomInt(study.seats.length)]?.key ?? null) : null;

  return db.transaction(async (tx) => {
    const [world] = await tx
      .insert(worlds)
      .values({
        studyVersionId: versionId,
        launchId: inLaunch?.launchId ?? null,
        position: inLaunch?.position ?? null,
        replacesWorldId:
          inLaunch && "replacesWorldId" in inLaunch ? inLaunch.replacesWorldId : null,
        cellKey: cell.key,
        cell: cell.levels,
        firstSeat,
      })
      .returning({ id: worlds.id });
    if (!world) throw new Error("The world wasn't saved.");

    await tx
      .insert(channels)
      .values(study.channels.map((channel) => ({ worldId: world.id, key: channel.key })));
    const made = await tx
      .insert(seats)
      .values(study.seats.map((seat) => ({ worldId: world.id, key: seat.key })))
      .returning({ seatId: seats.id, key: seats.key });

    const withTokens = made.map((seat) => ({ ...seat, token: newToken() }));
    await tx
      .insert(seatLinks)
      .values(
        withTokens.map((seat) => ({ seatId: seat.seatId, tokenHash: hashToken(seat.token) })),
      );

    await recordEvent(tx, {
      type: "world.created",
      worldId: world.id,
      payload: {
        versionId,
        seats: made.length,
        launchId: inLaunch?.launchId ?? null,
        position: inLaunch?.position ?? null,
        cellKey: cell.key,
        ...(firstSeat ? { firstSeat } : {}),
      },
    });
    return { worldId: world.id, seats: withTokens };
  });
}

/**
 * One version of a team's study, by the study's name: the newest, or the one with a number.
 * Null if there's no such study or version.
 */
export async function findVersion(
  db: Database,
  teamId: string,
  name: string,
  number?: number,
): Promise<{ studyId: string; versionId: string; number: number } | null> {
  const [version] = await db
    .select({
      studyId: studies.id,
      versionId: studyVersions.id,
      number: studyVersions.number,
    })
    .from(studyVersions)
    .innerJoin(studies, eq(studies.id, studyVersions.studyId))
    .where(
      and(
        eq(studies.teamId, teamId),
        eq(studies.name, name),
        number === undefined ? undefined : eq(studyVersions.number, number),
      ),
    )
    .orderBy(desc(studyVersions.number))
    .limit(1);
  return version ?? null;
}

/** The newest version of a team's study. Null if it has never been imported. */
export function latestVersion(
  db: Database,
  teamId: string,
  name: string,
): Promise<{ studyId: string; versionId: string; number: number } | null> {
  return findVersion(db, teamId, name);
}
