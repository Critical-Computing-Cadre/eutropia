import {
  mediatorRuns,
  type SpellCheck,
  type SpellCheckMediator,
  type SpellCheckStatus,
  type StudyDefinition,
  taskContentFor,
} from "@eutropia/core";
import {
  type Database,
  type MediationResult,
  recordEvent,
  settleMediation,
  type Transaction,
} from "@eutropia/db";
import { type CheckResult, checkCorrection, wordsOf } from "@eutropia/mediators";
import { type CallResult, callModel, type Providers } from "@eutropia/models";
import { landmarkNames } from "@eutropia/tasks";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Job } from "../jobs.ts";
import { placeOf } from "../place.ts";
import { describeError } from "../report.ts";

/**
 * How long before the partner's copy is due by the delay rule a spell-check has to be done. What
 * comes after that is dropped, and the message goes as typed: it's never held for a mediator.
 */
export const SPELL_CHECK_MARGIN_MS = 250;

/** The spell-check that runs on a channel in a round's state, if one does. */
export function spellCheckFor(
  study: StudyDefinition,
  channelKey: string,
  state: string | null,
): SpellCheckMediator | null {
  for (const mediator of study.mediators) {
    if (mediator.kind !== "spell-check" || mediator.channel !== channelKey) continue;
    if (mediatorRuns(study, mediator.key, channelKey, state)) return mediator;
  }
  return null;
}

/** What the model is told. The measurement in `tools/spell-measure` uses it too. */
export const SPELL_SYSTEM = [
  "You correct the spelling in one message from a text chat.",
  "Fix spelling mistakes and obvious typos only.",
  "Don't change, add, remove or reorder words, and don't join or split them.",
  "Keep the meaning, the capital letters and the punctuation exactly as they are.",
  "Return the whole message, corrected, even when nothing needed correcting.",
].join(" ");

/** What the model has to answer with: the whole message. */
export const spellAnswerSchema = z.object({ text: z.string() });

/**
 * Decides what a proposed correction does: `unchanged` if it has the same words as what was
 * typed (spaced differently or not), `applied` if it passes every check, and `rejected` if not.
 */
export function judgeCorrection(
  typed: string,
  proposed: string,
  checks: SpellCheck[],
  landmarks: string[],
): { status: "applied" | "unchanged" | "rejected"; checks: CheckResult[] } {
  const results = checkCorrection(typed, proposed, checks, landmarks);
  // The same words, spaced differently or not, is no correction: the copy stays as typed.
  if (wordsOf(proposed).join(" ") === wordsOf(typed).join(" ")) {
    return { status: "unchanged", checks: results };
  }
  return {
    status: results.every((check) => check.passed) ? "applied" : "rejected",
    checks: results,
  };
}

/**
 * The text the partner is shown for an applied correction: what was typed, its spacing kept
 * exactly, with each word replaced by the corrected word at the same place. The checks compare
 * words only, so any change the model made to the spacing never reaches the partner.
 *
 * An applied correction has passed its checks, so its words line up one to one with the typed
 * ones; if they don't, that's a mistake in the code, and it throws.
 */
export function partnerText(typed: string, proposed: string): string {
  const words = wordsOf(proposed);
  const pieces = typed.split(/(\s+)/);
  // split with a group alternates words and the whitespace between them, starting with a word,
  // which is empty when the message starts with whitespace.
  let at = 0;
  const text = pieces
    .map((piece, index) => (index % 2 === 1 || piece === "" ? piece : (words[at++] ?? piece)))
    .join("");
  if (at !== words.length) {
    throw new Error("The corrected words don't line up with the typed ones.");
  }
  return text;
}

/** How a call that didn't answer settles the spell-check. A refusal is a failure to correct. */
const NO_ANSWER: Record<Exclude<CallResult["status"], "ok">, SpellCheckStatus> = {
  late: "late",
  failed: "failed",
  refused: "failed",
  "over-budget": "over-budget",
};

/**
 * Adds a spell-check's step to every other seat's copy of a message not yet released, and with
 * `text`, changes those copies to it. The sender's own copy is never touched.
 *
 * It locks those deliveries: it's called after the mediation's row is settled, in the same
 * transaction, so the order is a mediation, then its deliveries.
 */
async function markCopies(
  tx: Transaction,
  messageId: string,
  step: { status: SpellCheckStatus; mediator: string },
  text: string | null,
): Promise<Date[]> {
  const steps = JSON.stringify([{ kind: "spell-check", ...step }]);
  const changed = await tx.execute<{ deliver_at: string }>(sql`
    update deliveries d set steps = d.steps || ${steps}::jsonb
      ${text === null ? sql`` : sql`, text = ${text}`}
    from messages m
    where m.id = d.message_id and d.message_id = ${messageId}
      and d.to_seat_id <> m.from_seat_id and d.released_at is null
    returning d.deliver_at::text`);
  return changed.map((row) => new Date(row.deliver_at));
}

/** How long a settled spell-check took, from the message being accepted. */
async function tookMs(tx: Transaction, mediationId: string): Promise<number> {
  const [row] = await tx.execute<{ ms: number }>(sql`
    select greatest(0, round(extract(epoch from (done_at - started_at)) * 1000))::int as ms
    from mediations where id = ${mediationId}`);
  return Number(row?.ms ?? 0);
}

/**
 * The spell job: a model proposes a correction to a message while it waits out its delay, and the
 * study's checks decide whether the partner sees it. Settled exactly once, by this or by the
 * release, whichever is first: a correction that comes after the release is dropped.
 *
 * `onChanged` is told when the corrected copies are due, so the server can be sure to release
 * them on time.
 */
export async function checkSpelling(
  db: Database,
  providers: Providers,
  job: Job,
  onChanged: (dueAt: Date[]) => void = () => {},
): Promise<void> {
  if (!job.messageId) return;
  const [found] = await db.execute<{
    text: string;
    from_seat_id: string;
    stage_key: string | null;
    mediation_id: string;
    mediator: string;
    status: string;
    left_ms: number | null;
  }>(sql`
    select m.text, m.from_seat_id, m.stage_key, md.id as mediation_id, md.mediator, md.status,
      (extract(epoch from (md.due_by - clock_timestamp())) * 1000)::float8 as left_ms
    from messages m join mediations md on md.message_id = m.id and md.kind = 'spell-check'
    where m.id = ${job.messageId}`);
  // Settled already: the release got there first.
  if (found?.status !== "pending") return;
  // The time left is the database's, counted down here from the moment it was read.
  const deadline = performance.now() + Number(found.left_ms ?? 0);

  const place = await placeOf(db, found.from_seat_id);
  const { study } = place;
  const stage = study.flow.find((candidate) => candidate.key === found.stage_key);
  const mediator = study.mediators.find(
    (candidate): candidate is SpellCheckMediator =>
      candidate.kind === "spell-check" && candidate.key === found.mediator,
  );
  const spec = mediator ? study.models[mediator.model] : undefined;

  /** Settles the spell-check and marks its copies, in one transaction; the copies due, if changed. */
  const settle = (result: MediationResult, corrected: string | null) =>
    db.transaction(async (tx) => {
      // Lock order, as in releaseDue: the world (key share, which the event below takes anyway),
      // then the mediation, then its deliveries. The release takes seats between the world and the
      // mediation; this takes none. The release settles a message's mediation before it releases
      // any copy of it, so a copy can't go out while this changes it.
      await tx.execute(sql`select id from worlds where id = ${place.worldId} for key share`);
      if (!(await settleMediation(tx, found.mediation_id, result))) return [];
      const due = await markCopies(
        tx,
        job.messageId ?? "",
        { status: result.status, mediator: found.mediator },
        corrected,
      );
      await recordEvent(tx, {
        type: "mediation.done",
        worldId: place.worldId,
        seatId: found.from_seat_id,
        payload: {
          messageId: job.messageId ?? "",
          mediator: found.mediator,
          status: result.status,
          ms: await tookMs(tx, found.mediation_id),
        },
      });
      return corrected === null ? [] : due;
    });

  // The id of the model's call, once it has answered.
  let answered: string | null = null;
  let dueAt: Date[];
  try {
    let result: MediationResult;
    let corrected: string | null = null;
    const budgetMs = Math.floor(deadline - performance.now());
    if (!stage || !mediator || !spec) {
      // A frozen version can't lose its spell-check, so this is a mistake in the code.
      result = { status: "failed" };
    } else if (budgetMs <= 0) {
      result = { status: "late" };
    } else {
      const [world] = await db.execute<{ study_id: string; launch_id: string | null }>(sql`
        select v.study_id, w.launch_id from worlds w
        join study_versions v on v.id = w.study_version_id where w.id = ${place.worldId}`);
      const call = await callModel(db, providers, {
        purpose: "spell",
        studyId: world?.study_id ?? "",
        launchId: world?.launch_id ?? null,
        worldId: place.worldId,
        seatId: found.from_seat_id,
        limitUsd: study.spending?.limitUsd ?? 0,
        spec,
        system: SPELL_SYSTEM,
        messages: [{ role: "user", text: found.text }],
        schema: spellAnswerSchema,
        budgetMs: Math.max(1, Math.floor(deadline - performance.now())),
      });
      if (call.status === "ok") {
        answered = call.callId;
        const proposed = (call.parsed as z.infer<typeof spellAnswerSchema>).text;
        const set = taskContentFor(study, place.cell, stage);
        const { status, checks } = judgeCorrection(
          found.text,
          proposed,
          mediator.checks,
          set ? landmarkNames(set) : [],
        );
        result = { status, proposed, checks, callId: call.callId };
        if (status === "applied") corrected = partnerText(found.text, proposed);
      } else {
        result = { status: NO_ANSWER[call.status], callId: call.callId };
      }
    }
    dueAt = await settle(result, corrected);
  } catch (error) {
    // Something went wrong after the model answered, and before the settle committed. Settled
    // `failed` with its call, in a fresh transaction, and the message goes as typed. Before an
    // answer, or if this fails too, the release settles it `late` when it comes due.
    if (answered === null) throw error;
    console.error(`A spell-check failed after the model answered: ${describeError(error)}`);
    await settle({ status: "failed", callId: answered }, null);
    return;
  }
  if (dueAt.length > 0) onChanged(dueAt);
}

/**
 * Called by the release, in its transaction, with the seats it holds: settles as `late` every
 * spell-check still pending on a message it's about to release, and marks its copies so. The
 * message goes as typed, on time.
 *
 * Lock order: the release already holds the worlds and seats. This locks the mediations, in id
 * order, then their deliveries, before the release marks any delivery released.
 */
export async function settleLate(
  tx: Transaction,
  seatIds: ReturnType<typeof sql.join>,
  now: ReturnType<typeof sql>,
): Promise<void> {
  const pending = await tx.execute<{
    id: string;
    message_id: string;
    mediator: string;
    from_seat_id: string;
    world_id: string;
  }>(sql`
    select md.id, md.message_id, md.mediator, m.from_seat_id, s.world_id
    from mediations md
    join messages m on m.id = md.message_id
    join seats s on s.id = m.from_seat_id
    where md.status = 'pending' and md.message_id in (
      -- Another seat's copy coming due, not the sender's own, which is due as soon as it's sent.
      select d.message_id from deliveries d join messages dm on dm.id = d.message_id
      where d.to_seat_id in (${seatIds}) and d.to_seat_id <> dm.from_seat_id
        and d.released_at is null and d.deliver_at <= ${now}
    )
    order by md.id`);
  for (const row of pending) {
    // False: the spell job settled it a moment ago, and its copies already say how.
    if (!(await settleMediation(tx, row.id, { status: "late" }))) continue;
    await markCopies(tx, row.message_id, { status: "late", mediator: row.mediator }, null);
    await recordEvent(tx, {
      type: "mediation.done",
      worldId: row.world_id,
      seatId: row.from_seat_id,
      payload: {
        messageId: row.message_id,
        mediator: row.mediator,
        status: "late",
        ms: await tookMs(tx, row.id),
      },
    });
  }
}
