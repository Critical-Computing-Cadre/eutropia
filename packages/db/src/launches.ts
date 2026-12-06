import { randomInt } from "node:crypto";
import type { Ending } from "@eutropia/core";
import { codesFor } from "@eutropia/recruit";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Database, Transaction } from "./client.ts";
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

/** The largest seed a launch can have: it's kept in a Postgres `integer`. */
export const MAX_SEED = 2 ** 31 - 1;

/** Whether a number can be a launch's seed: a whole number from 0 to `MAX_SEED`. */
export function isSeed(seed: number): boolean {
  return Number.isInteger(seed) && seed >= 0 && seed <= MAX_SEED;
}

/** A new seed, drawn at random. Any whole number in range will do. */
export function drawSeed(): number {
  return randomInt(MAX_SEED + 1);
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
  request: {
    studyId: string;
    versionId: string;
    by: string;
    /** The seed to use, as a dry run printed it. Left out, one is drawn. */
    seed?: number | undefined;
    /** For `study simulate`: a launch that never pays and is left out of exports (ADR 35). */
    simulated?: boolean;
  },
): Promise<Launched> {
  if (request.seed !== undefined && !isSeed(request.seed)) {
    throw new Error(`A seed is a whole number from 0 to ${MAX_SEED}, not ${request.seed}.`);
  }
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
        // It's kept, so the cells can be worked out again.
        seed: request.seed ?? drawSeed(),
        codes: codesFor(await readDefinition(tx, request.versionId)),
        openedBy: request.by,
        simulated: request.simulated ?? false,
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
 * Stops a study taking new people. Everyone already in a world carries on to the end. With
 * `launchId`, it stops only that launch, if it's still the open one: `study simulate` closes its
 * own, and never a real launch opened after someone stopped the simulation by hand.
 */
export async function stopLaunch(
  db: Database,
  studyId: string,
  by: string,
  launchId?: string,
): Promise<{ status: "stopped"; code: string } | { status: "not-open" }> {
  return db.transaction(async (tx) => {
    const [closed] = await tx
      .update(launches)
      .set({ closedAt: sql`clock_timestamp()`, closedBy: by })
      .where(
        and(
          eq(launches.studyId, studyId),
          isNull(launches.closedAt),
          launchId === undefined ? undefined : eq(launches.id, launchId),
        ),
      )
      .returning({ id: launches.id, code: launches.code });
    if (!closed) return { status: "not-open" };
    await recordEvent(tx, { type: "study.stopped", payload: { launchId: closed.id } });
    return { status: "stopped", code: closed.code };
  });
}

/**
 * Stops the platform paying this launch's bonuses, until they're resumed. What's owed is still
 * written to the ledger, and waits. A payment already being paid finishes. Pausing a launch that's
 * already paused changes nothing and records nothing, so the first pause's time and name stay.
 */
export async function pausePayments(
  db: Database,
  launchId: string,
  by: string,
): Promise<"paused" | "already-paused"> {
  return db.transaction(async (tx) => {
    const [paused] = await tx
      .update(launches)
      .set({ paymentsPausedAt: sql`clock_timestamp()`, paymentsPausedBy: by })
      .where(and(eq(launches.id, launchId), isNull(launches.paymentsPausedAt)))
      .returning({ id: launches.id });
    if (!paused) {
      await mustExist(tx, launchId);
      return "already-paused";
    }
    await recordEvent(tx, { type: "payments.paused", payload: { launchId, by } });
    return "paused";
  });
}

/** Lets the platform pay this launch's bonuses again. A launch that isn't paused is left alone. */
export async function resumePayments(
  db: Database,
  launchId: string,
  by: string,
): Promise<"resumed" | "not-paused"> {
  return db.transaction(async (tx) => {
    const [resumed] = await tx
      .update(launches)
      .set({ paymentsPausedAt: null, paymentsPausedBy: null })
      .where(and(eq(launches.id, launchId), isNotNull(launches.paymentsPausedAt)))
      .returning({ id: launches.id });
    if (!resumed) {
      await mustExist(tx, launchId);
      return "not-paused";
    }
    await recordEvent(tx, { type: "payments.resumed", payload: { launchId, by } });
    return "resumed";
  });
}

async function mustExist(tx: Transaction, launchId: string): Promise<void> {
  const [found] = await tx
    .select({ id: launches.id })
    .from(launches)
    .where(eq(launches.id, launchId));
  if (!found) throw new Error(`There's no launch ${launchId}.`);
}
