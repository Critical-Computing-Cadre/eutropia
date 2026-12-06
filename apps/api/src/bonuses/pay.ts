import { type PaymentStatus, PROBLEM_MAX } from "@eutropia/core";
import {
  type Database,
  launches,
  ledger,
  participants,
  payments,
  prolificStatus,
  recordEvent,
  type Transaction,
} from "@eutropia/db";
import { type BonusSetup, type ProlificClient, ProlificError } from "@eutropia/recruit";
import { and, asc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { studyOfLaunch } from "../flow/person.ts";
import { describeError } from "../report.ts";

/*
 * Pays what the ledger says is owed, through Prolific, one payment for each world.
 *
 * A payment moves: `set-up` (Prolific has the bonus, unpaid) -> `paying` (claimed by one copy of
 * the server, which is calling Prolific to pay it) -> `paid`. Off that path it can be `refused`
 * (over the study's cap) or `failed` (nothing was asked of Prolific, or it wasn't set up), when
 * its ledger rows are left free for a later try; or `uncertain` (it may have been paid: a person
 * checks Prolific and settles it).
 *
 * Paying twice is what this must never do. Three things stop it:
 * - A world has at most one payment that isn't `refused` or `failed` (the `payments_one_live`
 *   index), and set-ups for one study are taken one at a time, under an advisory lock.
 * - Only the copy whose update moves a payment from `set-up` to `paying` calls Prolific to pay it.
 * - Once a pay call has been made, any answer but success makes the payment `uncertain`, which is
 *   never retried: even a 4xx could come after Prolific paid. So does a copy that stopped while
 *   paying.
 *
 * Lock order (ADR 29 has the rest; ADR 31 adds this to it): the payer takes no world lock and no
 * launch lock. In a set-up it takes the advisory lock for the study's payments first, then the
 * world's unpaid ledger rows `for update`, and holds only those while Prolific is called. The
 * payment is inserted after the call, so the key shares its insert takes on the world's and the
 * launch's rows are held only for the moment before the commit: the lobby and the dropout sweep,
 * which take those rows `for update`, never wait on Prolific. Nothing that holds a world or a
 * launch waits for the advisory lock or for a ledger or payment row, so there's no cycle.
 */

/** How many worlds one beat sets up, at most. The rest wait for the next beat. */
const WORLDS_A_BEAT = 10;
/** How many set-up payments one beat pays, at most. */
const PAYMENTS_A_BEAT = 10;
/** A world whose last try failed, or was refused, waits this long before it's tried again. */
const RETRY_AFTER = sql`interval '10 minutes'`;
/** A world with this many failed or refused tries isn't tried again by itself. */
export const MOST_TRIES = 3;
/** The statuses whose total, with Prolific's fees, counts against the study's cap. */
export const SPENT_STATUSES = ["set-up", "paying", "paid", "uncertain"] as const;
/** A payment claimed longer ago than this was claimed by a copy that stopped. */
const STALE_CLAIM = sql`interval '2 minutes'`;

export const TOKEN_REFUSED = "Prolific refused the token";
export const OVER_THE_CAP = "over the study's cap";
export const STOPPED_WHILE_PAYING = "the server stopped while paying; check Prolific";
export const PAID_LATE = "Prolific answered that it paid, after the server had marked it uncertain";
export const INTERNAL_ERROR = "internal error";

/** Says whether the payer should stop before its next world or payment. */
export type ShouldStop = () => boolean;
const never: ShouldStop = () => false;

/**
 * One beat of the payer. With no client it does nothing. While Prolific refuses the token it only
 * marks stale claims. `shouldStop` is asked between worlds and between payments, so a copy that's
 * closing finishes the one it's on and starts no other. Returns how many payments it made or moved
 * on, so a caller can run it until it finds nothing.
 */
export async function payBonuses(
  db: Database,
  prolific: ProlificClient | null,
  shouldStop: ShouldStop = never,
): Promise<number> {
  if (!prolific) return 0;
  let moved = await markStaleClaims(db);
  if (shouldStop() || (await tokenRefused(db))) return moved;
  moved += await setUpBonuses(db, prolific, shouldStop);
  if (shouldStop() || (await tokenRefused(db))) return moved;
  moved += await paySetUp(db, prolific, shouldStop);
  return moved;
}

/**
 * A restart is how the token is changed (it's read from the environment when a copy starts), so a
 * copy starting clears the note that Prolific refused it. If the token is still wrong, the first
 * call to Prolific sets the note again.
 */
export async function clearTokenRefusal(db: Database): Promise<void> {
  await db.update(prolificStatus).set({ tokenRefusedAt: null, problem: null });
}

async function tokenRefused(db: Database | Transaction): Promise<boolean> {
  const [status] = await db
    .select({ at: prolificStatus.tokenRefusedAt })
    .from(prolificStatus)
    .where(eq(prolificStatus.key, "prolific"));
  return Boolean(status?.at);
}

/** Notes, for every copy's monitor, that Prolific refused the token. Never the token itself. */
async function noteTokenRefused(tx: Transaction): Promise<void> {
  await tx
    .insert(prolificStatus)
    .values({ key: "prolific", tokenRefusedAt: sql`clock_timestamp()`, problem: TOKEN_REFUSED })
    .onConflictDoUpdate({
      target: prolificStatus.key,
      set: { tokenRefusedAt: sql`clock_timestamp()`, problem: TOKEN_REFUSED },
    });
}

/** What went wrong, short enough to record. The client never puts the token in an error. */
function problemOf(error: unknown, doing: string): string {
  const text =
    error instanceof ProlificError
      ? `Prolific answered ${error.status} when ${doing}: ${error.message}`
      : error instanceof Error
        ? error.message
        : `Something went wrong when ${doing}.`;
  return text.slice(0, PROBLEM_MAX);
}

const isTokenRefused = (error: unknown) => error instanceof ProlificError && error.status === 401;

/**
 * A copy that claimed a payment and then stopped can't say whether Prolific paid it. Each beat
 * marks such claims `uncertain`, for a person to check.
 */
async function markStaleClaims(db: Database): Promise<number> {
  return db.transaction(async (tx) => {
    const stale = await tx
      .update(payments)
      .set({ status: "uncertain", problem: STOPPED_WHILE_PAYING })
      .where(
        and(
          eq(payments.status, "paying"),
          sql`${payments.payingAt} < clock_timestamp() - ${STALE_CLAIM}`,
        ),
      )
      .returning();
    for (const payment of stale) {
      console.error(
        `Payment ${payment.id} of world ${payment.worldId} is uncertain: ${STOPPED_WHILE_PAYING}.`,
      );
      await recordPayment(tx, "payment.uncertain", payment);
    }
    return stale.length;
  });
}

/**
 * The SQL that says a world is owed something unpaid and may be set up now: it has a positive
 * ledger row in no payment, its launch's payments aren't paused, it has no live payment, its last
 * failed or refused try ended over 10 minutes ago, and it hasn't had 3 of them. Read once without
 * locks to pick the worlds, and again under the study's lock. A try from before `failed_at`
 * existed counts from when it was made.
 */
function readyToSetUp(worldId: SQL) {
  return sql`
    exists (
      select 1 from ledger g join launches l on l.id = g.launch_id
      where g.world_id = ${worldId} and g.payment_id is null and g.amount_cents > 0
        and l.payments_paused_at is null and not l.simulated)
    and not exists (
      select 1 from payments p
      where p.world_id = ${worldId} and p.status not in ('refused', 'failed'))
    and not exists (
      select 1 from payments p
      where p.world_id = ${worldId} and p.status in ('refused', 'failed')
        and coalesce(p.failed_at, p.created_at) > clock_timestamp() - ${RETRY_AFTER})
    and (
      select count(*) from payments p
      where p.world_id = ${worldId} and p.status in ('refused', 'failed')) < ${MOST_TRIES}`;
}

/** Sets up a payment for each world that's ready, up to the beat's limit. */
export async function setUpBonuses(
  db: Database,
  prolific: ProlificClient,
  shouldStop: ShouldStop = never,
): Promise<number> {
  // Driven from the ledger's unpaid rows, which are few, rather than from every world.
  const worlds = await db.execute<{ world_id: string; launch_id: string }>(sql`
    select g.world_id, g.launch_id from ledger g
    where g.payment_id is null and g.amount_cents > 0 and ${readyToSetUp(sql`g.world_id`)}
    group by g.world_id, g.launch_id
    order by min(g.at), g.world_id
    limit ${WORLDS_A_BEAT}`);
  let moved = 0;
  for (const world of worlds) {
    if (shouldStop()) break;
    const attempt: Attempt = { calledProlific: false, amountCents: 0 };
    try {
      const outcome = await setUpWorld(db, prolific, world.world_id, world.launch_id, attempt);
      if (outcome !== "skipped") moved += 1;
      // Every other call would be refused too.
      if (outcome === "token-refused") return moved;
    } catch (error) {
      console.error(
        `Setting up the bonus of world ${world.world_id} failed: ${describeError(error)}`,
      );
      // Prolific was asked, and then the transaction rolled back with nothing recorded. Recorded
      // now as a failed try, so the wait and the limit on tries hold and the next beat doesn't
      // call Prolific again at once. Any set-up Prolific made is left unpaid.
      if (attempt.calledProlific) {
        try {
          await recordInternalError(db, world.world_id, world.launch_id, attempt.amountCents);
          moved += 1;
        } catch (again) {
          console.error(
            `Recording the failed try of world ${world.world_id} failed: ${describeError(again)}`,
          );
        }
      }
    }
  }
  return moved;
}

/** What a set-up got as far as, for when it fails unexpectedly. */
interface Attempt {
  calledProlific: boolean;
  amountCents: number;
}

async function recordInternalError(
  db: Database,
  worldId: string,
  launchId: string,
  amountCents: number,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [failed] = await tx
      .insert(payments)
      .values({
        launchId,
        worldId,
        amountCents,
        status: "failed",
        problem: INTERNAL_ERROR,
        failedAt: sql`clock_timestamp()`,
      })
      .returning();
    if (!failed) throw new Error("The payment wasn't saved.");
    await recordPayment(tx, "payment.failed", failed);
  });
}

type Payment = typeof payments.$inferSelect;

async function recordPayment(
  tx: Transaction,
  type:
    | "payment.set-up"
    | "payment.paid"
    | "payment.refused"
    | "payment.uncertain"
    | "payment.failed",
  payment: Payment,
): Promise<void> {
  await recordEvent(tx, {
    type,
    worldId: payment.worldId,
    payload: {
      paymentId: payment.id,
      worldId: payment.worldId,
      status: payment.status as PaymentStatus,
      amountCents: payment.amountCents,
      ...(payment.totalCents === null ? {} : { totalCents: payment.totalCents }),
      ...(payment.problem === null ? {} : { problem: payment.problem }),
    },
  });
}

/**
 * Transaction one, for one world. Under the study's advisory lock, and with the world's unpaid
 * ledger rows locked, it checks again that the world is ready, adds up what the study has spent
 * and asks Prolific to set the bonus up. Only then does it insert the payment, as it turned out:
 * `set-up` with the rows linked to it, or `refused` or `failed` with the rows left free.
 */
function setUpWorld(
  db: Database,
  prolific: ProlificClient,
  worldId: string,
  launchId: string,
  attempt: Attempt,
): Promise<"skipped" | "done" | "token-refused"> {
  return db.transaction(async (tx) => {
    const [launch] = await tx
      .select({ studyId: launches.studyId })
      .from(launches)
      .where(eq(launches.id, launchId));
    if (!launch) throw new Error(`There's no launch ${launchId}.`);
    // The cap is the study's, across all its launches, so set-ups for one study are taken one at
    // a time. The key is the study's id, the same for every launch of it. Held to the commit.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`payments:${launch.studyId}`}, 0))`,
    );
    const [ready] = await tx.execute<{ ok: boolean }>(
      sql`select ${readyToSetUp(sql`${worldId}::uuid`)} as ok`,
    );
    if (!ready?.ok) return "skipped";

    const rows = await tx
      .select({
        id: ledger.id,
        participantId: ledger.participantId,
        amountCents: ledger.amountCents,
        studyId: participants.externalStudyId,
        sessionId: participants.externalSessionId,
      })
      .from(ledger)
      .innerJoin(participants, eq(participants.id, ledger.participantId))
      .where(
        and(eq(ledger.worldId, worldId), isNull(ledger.paymentId), sql`${ledger.amountCents} > 0`),
      )
      .orderBy(asc(ledger.participantId), asc(ledger.reason))
      .for("update", { of: ledger });
    if (rows.length === 0) return "skipped";

    // One line for each person: the sum of their unpaid rows. Zero rows were left out above.
    const people = new Map<
      string,
      { studyId: string | null; sessionId: string | null; cents: number }
    >();
    for (const row of rows) {
      const person = people.get(row.participantId);
      if (person) person.cents += row.amountCents;
      else
        people.set(row.participantId, {
          studyId: row.studyId,
          sessionId: row.sessionId,
          cents: row.amountCents,
        });
    }
    const amountCents = rows.reduce((sum, row) => sum + row.amountCents, 0);
    attempt.amountCents = amountCents;

    const [spentRow] = await tx.execute<{ spent: string }>(sql`
      select coalesce(sum(p.total_cents), 0) as spent
      from payments p join launches l on l.id = p.launch_id
      where l.study_id = ${launch.studyId}
        and p.status in (${sql.join(
          SPENT_STATUSES.map((status) => sql`${status}`),
          sql`, `,
        )})`);
    const spent = Number(spentRow?.spent ?? 0);
    const study = await studyOfLaunch(tx, launchId);

    /** Inserts the payment as it turned out, links the rows if it's set up, and records it. */
    const record = async (
      outcome:
        | { status: "set-up"; setUp: BonusSetup }
        | { status: "refused" | "failed"; problem: string; setUp?: BonusSetup },
    ) => {
      const ended = outcome.status !== "set-up";
      const [made] = await tx
        .insert(payments)
        .values({
          launchId,
          worldId,
          amountCents,
          status: outcome.status,
          ...(outcome.setUp
            ? { prolificBonusId: outcome.setUp.id, totalCents: outcome.setUp.totalCents }
            : {}),
          ...(ended
            ? { problem: outcome.problem.slice(0, PROBLEM_MAX), failedAt: sql`clock_timestamp()` }
            : {}),
        })
        .returning();
      if (!made) throw new Error("The payment wasn't saved.");
      if (!ended) {
        await tx
          .update(ledger)
          .set({ paymentId: made.id })
          .where(
            inArray(
              ledger.id,
              rows.map((row) => row.id),
            ),
          );
      }
      await recordPayment(
        tx,
        outcome.status === "set-up"
          ? "payment.set-up"
          : outcome.status === "refused"
            ? "payment.refused"
            : "payment.failed",
        made,
      );
      if (ended) console.error(`Payment ${made.id} of world ${worldId} is ${made.status}.`);
    };

    if (!study.bonuses) {
      await record({ status: "failed", problem: "The launch's study has no bonuses, so no cap." });
      return "done";
    }
    // Whole cents, rounded down, so a cap like $4.15 is never read as a fraction more.
    const capCents = Math.floor(study.bonuses.limitUsd * 100 + 1e-6);

    const studyIds = new Set([...people.values()].map((person) => person.studyId));
    const [prolificStudyId] = studyIds;
    if ([...people.values()].some((person) => !person.sessionId)) {
      await record({
        status: "failed",
        problem: "Someone owed a bonus has no Prolific session id.",
      });
      return "done";
    }
    if (studyIds.size !== 1 || !prolificStudyId) {
      await record({
        status: "failed",
        problem: prolificStudyId
          ? "The people owed a bonus came from more than one Prolific study."
          : "Someone owed a bonus has no Prolific study id.",
      });
      return "done";
    }
    // Over before Prolific's fees: no need to ask Prolific.
    if (spent + amountCents > capCents) {
      await record({ status: "refused", problem: OVER_THE_CAP });
      return "done";
    }

    // Prolific is called inside this transaction on purpose: the study's lock is held until the
    // cost is known and recorded, so two set-ups can never both fit under the cap by each
    // reading what was spent before the other. Nothing has been written yet, so the only locks
    // held are the advisory lock and the ledger rows (see "Lock order" above). A set-up pays
    // nothing, so one left behind by a rollback costs nothing.
    let setUp: BonusSetup;
    attempt.calledProlific = true;
    try {
      setUp = await prolific.setUpBonus(
        prolificStudyId,
        [...people.values()].map((person) => ({
          submissionId: person.sessionId as string,
          cents: person.cents,
        })),
      );
    } catch (error) {
      await record({ status: "failed", problem: problemOf(error, "setting up the bonus") });
      if (isTokenRefused(error)) {
        await noteTokenRefused(tx);
        return "token-refused";
      }
      return "done";
    }

    if (setUp.amountCents !== amountCents) {
      // Prolific would pay a different amount from the ledger's. Left unpaid, for a person.
      await record({
        status: "failed",
        problem: `Prolific set up ${setUp.amountCents} cents, not the ${amountCents} owed.`,
        setUp,
      });
      return "done";
    }
    if (spent + setUp.totalCents > capCents) {
      // Prolific keeps the set-up, unpaid. That costs nothing.
      await record({ status: "refused", problem: OVER_THE_CAP, setUp });
      return "done";
    }
    await record({ status: "set-up", setUp });
    return "done";
  });
}

/**
 * Transaction two, for each `set-up` payment in a launch that isn't paused, including any left
 * by a copy that stopped: claim it, call Prolific to pay it outside any transaction, and record
 * what came of it. Stops if Prolific has refused the token, even from another copy.
 */
export async function paySetUp(
  db: Database,
  prolific: ProlificClient,
  shouldStop: ShouldStop = never,
): Promise<number> {
  const ready = await db
    .select({ id: payments.id })
    .from(payments)
    .innerJoin(launches, eq(launches.id, payments.launchId))
    .where(and(eq(payments.status, "set-up"), isNull(launches.paymentsPausedAt)))
    .orderBy(asc(payments.createdAt), asc(payments.id))
    .limit(PAYMENTS_A_BEAT);
  let moved = 0;
  for (const { id } of ready) {
    if (shouldStop() || (await tokenRefused(db))) break;
    try {
      const outcome = await payOne(db, prolific, id);
      if (outcome !== "skipped") moved += 1;
      if (outcome === "token-refused") return moved;
    } catch (error) {
      console.error(`Paying payment ${id} failed: ${describeError(error)}`);
    }
  }
  return moved;
}

async function payOne(
  db: Database,
  prolific: ProlificClient,
  paymentId: string,
): Promise<"skipped" | "done" | "token-refused"> {
  // The claim. Only one copy's update finds it still `set-up`, and only that copy calls Prolific.
  // It commits before the call, so a copy that stops during the call leaves it `paying`.
  const [claimed] = await db
    .update(payments)
    .set({ status: "paying", payingAt: sql`clock_timestamp()` })
    .where(
      and(
        eq(payments.id, paymentId),
        eq(payments.status, "set-up"),
        sql`exists (select 1 from launches l
          where l.id = ${payments.launchId} and l.payments_paused_at is null)`,
      ),
    )
    .returning();
  if (!claimed) return "skipped";
  if (!claimed.prolificBonusId) {
    // Can't happen: a set-up is inserted with Prolific's id. Nothing was asked of Prolific.
    await db.transaction(async (tx) => {
      const [failed] = await tx
        .update(payments)
        .set({
          status: "failed",
          problem: "The payment had no Prolific bonus id.",
          failedAt: sql`clock_timestamp()`,
        })
        .where(eq(payments.id, claimed.id))
        .returning();
      await tx.update(ledger).set({ paymentId: null }).where(eq(ledger.paymentId, claimed.id));
      if (failed) await recordPayment(tx, "payment.failed", failed);
    });
    return "done";
  }

  let failure: unknown = null;
  let paid = true;
  try {
    // Prolific warns that asking twice pays twice. This is the one call for this bonus.
    await prolific.payBonus(claimed.prolificBonusId);
  } catch (error) {
    paid = false;
    failure = error;
  }

  return db.transaction(async (tx) => {
    // Only from `paying`: if a stale-claim sweep already made it `uncertain`, that stays.
    const still = and(eq(payments.id, claimed.id), eq(payments.status, "paying"));
    if (paid) {
      const [done] = await tx
        .update(payments)
        .set({ status: "paid", paidAt: sql`clock_timestamp()` })
        .where(still)
        .returning();
      if (done) {
        await recordPayment(tx, "payment.paid", done);
        return "done";
      }
      // Swept as stale while the call was out. It stays uncertain, but whoever settles it can
      // see that Prolific said it paid.
      await tx
        .update(payments)
        .set({ problem: PAID_LATE })
        .where(and(eq(payments.id, claimed.id), eq(payments.status, "uncertain")));
      console.error(`Payment ${claimed.id} was paid, after it had been marked uncertain.`);
      return "done";
    }
    // Any answer but success, even a 4xx, could come after Prolific paid: the payment is
    // uncertain, its rows stay with it, and it's never tried again. A person checks Prolific.
    const [unsure] = await tx
      .update(payments)
      .set({ status: "uncertain", problem: problemOf(failure, "paying the bonus") })
      .where(still)
      .returning();
    if (unsure) {
      console.error(`Payment ${unsure.id} of world ${unsure.worldId} is uncertain.`);
      await recordPayment(tx, "payment.uncertain", unsure);
    }
    if (isTokenRefused(failure)) {
      await noteTokenRefused(tx);
      return "token-refused";
    }
    return "done";
  });
}
