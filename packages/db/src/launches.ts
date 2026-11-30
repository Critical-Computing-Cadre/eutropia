import { randomInt } from "node:crypto";
import type { Ending } from "@eutropia/core";
import { codesFor } from "@eutropia/recruit";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "./client.ts";
import { recordEvent } from "./events.ts";
import { launches, studies, studyVersions } from "./schema.ts";
import { readDefinition } from "./studies.ts";

const CODE_LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";
const CODE_LENGTH = 12;

/** What a study's link carries. It isn't a secret, only long enough not to be guessed by chance. */
function newCode(): string {
  return Array.from(
    { length: CODE_LENGTH },
    () => CODE_LETTERS[randomInt(CODE_LETTERS.length)],
  ).join("");
}

export type Launched =
  | {
      status: "launched";
      launchId: string;
      code: string;
      seed: number;
      /** The completion code for each ending. They're given here once, to be put into Prolific. */
      codes: Partial<Record<Ending, string>>;
    }
  | { status: "already-open"; code: string };

/**
 * Opens a study to participants, running one of its versions. A study has one launch open at a
 * time: asked again while one is open, this says which, and changes nothing.
 */
export async function launchStudy(
  db: Database,
  request: { studyId: string; versionId: string; by: string },
): Promise<Launched> {
  return db.transaction(async (tx) => {
    // The study's row is locked, so two launches at once are taken one after the other.
    const [study] = await tx
      .select({ id: studies.id })
      .from(studies)
      .where(eq(studies.id, request.studyId))
      .for("update");
    if (!study) throw new Error(`There's no study ${request.studyId}.`);

    const [version] = await tx
      .select({ id: studyVersions.id })
      .from(studyVersions)
      .where(
        and(eq(studyVersions.id, request.versionId), eq(studyVersions.studyId, request.studyId)),
      );
    if (!version) throw new Error(`The study has no version ${request.versionId}.`);

    const [open] = await tx
      .select({ code: launches.code })
      .from(launches)
      .where(and(eq(launches.studyId, request.studyId), isNull(launches.closedAt)));
    if (open) return { status: "already-open", code: open.code };

    const [made] = await tx
      .insert(launches)
      .values({
        studyId: request.studyId,
        versionId: request.versionId,
        code: newCode(),
        // Any whole number will do. It's kept, so the cells can be worked out again.
        seed: randomInt(2 ** 31),
        codes: codesFor(await readDefinition(tx, request.versionId)),
        openedBy: request.by,
      })
      .returning({
        launchId: launches.id,
        code: launches.code,
        seed: launches.seed,
        codes: launches.codes,
      });
    if (!made) throw new Error("The launch wasn't saved.");

    await recordEvent(tx, {
      type: "study.launched",
      payload: {
        launchId: made.launchId,
        studyId: request.studyId,
        versionId: request.versionId,
        seed: made.seed,
      },
    });
    return { status: "launched", ...made };
  });
}

/**
 * Stops a study taking new people. Everyone already in a world carries on to the end.
 */
export async function stopLaunch(
  db: Database,
  studyId: string,
  by: string,
): Promise<{ status: "stopped"; code: string } | { status: "not-open" }> {
  return db.transaction(async (tx) => {
    const [closed] = await tx
      .update(launches)
      .set({ closedAt: sql`clock_timestamp()`, closedBy: by })
      .where(and(eq(launches.studyId, studyId), isNull(launches.closedAt)))
      .returning({ id: launches.id, code: launches.code });
    if (!closed) return { status: "not-open" };
    await recordEvent(tx, { type: "study.stopped", payload: { launchId: closed.id } });
    return { status: "stopped", code: closed.code };
  });
}
