import { completeStages, type Partner, type StudyDefinition, TOLD_KEY } from "@eutropia/core";
import {
  activityRuns,
  answers,
  type Database,
  participants,
  recordEvent,
  seats,
  type Transaction,
  worlds,
} from "@eutropia/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { arriveAt, stopChats } from "./flow/activity.ts";
import { moveTo } from "./flow/advance.ts";
import { endSession } from "./flow/endings.ts";
import { studyOfLaunch } from "./flow/person.ts";
import { announce } from "./hub.ts";
import { placeOf } from "./place.ts";
import { FRESH_C, STALE_AFTER_MS } from "./presence.ts";
import { noteIncomplete } from "./replace.ts";
import { describeError } from "./report.ts";

/**
 * Whether a world still has a chat ahead of it or under way. That's when its people are waited
 * for: once the last chat has ended, someone going away costs nobody anything. A chat that every
 * seat still taking part has gone past is ahead of nobody, even if it never ran: a dropout or a
 * report can send people on past chats, and they mustn't be dropped from the end survey.
 */
export async function chatAhead(
  db: Database | Transaction,
  worldId: string,
  study: StudyDefinition,
): Promise<boolean> {
  const chats = study.flow.filter((stage) => stage.step === "activity").map((stage) => stage.key);
  if (chats.length === 0) return false;
  const ended = await db
    .select({ stageKey: activityRuns.stageKey })
    .from(activityRuns)
    .where(and(eq(activityRuns.worldId, worldId), sql`${activityRuns.endedAt} is not null`));
  const over = new Set(ended.map((run) => run.stageKey));
  const open = chats.filter((key) => !over.has(key));
  if (open.length === 0) return false;
  const live = await db.execute<{ stage_key: string | null }>(sql`
    select distinct s.stage_key from seats s join participants p on p.seat_id = s.id
    where s.world_id = ${worldId} and p.ending is null`);
  // Nobody's left taking part: as before moves existed, the chats not over still count.
  if (live.length === 0) return true;
  const order = study.flow.map((stage) => stage.key);
  // A seat with no stage yet, or on the page that says the partner is an AI, is before them all.
  const earliest = Math.min(
    ...live.map((seat) =>
      seat.stage_key === null || seat.stage_key === TOLD_KEY ? -1 : order.indexOf(seat.stage_key),
    ),
  );
  return open.some((key) => order.indexOf(key) >= earliest);
}

/** The seats of a world whose person, or AI, is still taking part. */
export async function stayingSeats(tx: Transaction, worldId: string): Promise<string[]> {
  const staying = await tx
    .selectDistinct({ id: seats.id })
    .from(seats)
    .innerJoin(participants, eq(participants.seatId, seats.id))
    .where(and(eq(seats.worldId, worldId), isNull(participants.ending)));
  return staying.map((seat) => seat.id);
}

/** Tells everyone else in a seat's world to look at their place again. */
async function touchOthers(db: Database | Transaction, seatId: string): Promise<void> {
  const touched = await db.execute<{ id: string; world_id: string }>(sql`
    update seats set flow_version = flow_version + 1
    where world_id = (select world_id from seats where id = ${seatId}) and id <> ${seatId}
    returning id, world_id`);
  for (const seat of touched) {
    await announce(db, { kind: "flow", worldId: seat.world_id, seatId: seat.id });
  }
}

/**
 * Called when one of someone's connections has gone. If it was their last, they're away from
 * now, by the database's clock, and the others in their world are told to look again.
 */
export async function noteAway(db: Database, participantId: string): Promise<void> {
  const [gone] = await db.execute<{ seat_id: string | null }>(sql`
    update participants p set away_since = clock_timestamp()
    where p.id = ${participantId} and p.away_since is null and p.ending is null
      and not exists (select 1 from connections c where c.participant_id = p.id and ${FRESH_C})
    returning p.seat_id`);
  if (!gone) return;
  await recordEvent(db, {
    type: "participant.away",
    seatId: gone.seat_id,
    participantId,
    payload: { participantId },
  });
  if (gone.seat_id) await touchOthers(db, gone.seat_id);
}

/** Called when someone connects. If they were away, they aren't now, and the others are told. */
export async function noteBack(db: Database, participantId: string): Promise<void> {
  const [back] = await db.execute<{ seat_id: string | null; away_ms: number }>(sql`
    with was as (
      select away_since from participants where id = ${participantId} for update
    )
    update participants p set away_since = null
    from was
    where p.id = ${participantId} and was.away_since is not null
    returning p.seat_id,
      (extract(epoch from clock_timestamp() - was.away_since) * 1000)::int as away_ms`);
  if (!back) return;
  await recordEvent(db, {
    type: "participant.back",
    seatId: back.seat_id,
    participantId,
    payload: { participantId, awayMs: Math.max(0, back.away_ms) },
  });
  if (back.seat_id) await touchOthers(db, back.seat_id);
}

/**
 * What someone in a seat is told about the others in their world: here, away with a time by
 * which they have to be back, or gone for good. It never says why. Once nobody is being waited
 * for, it's always "here": there's nothing to tell.
 */
export async function partnerState(
  db: Database,
  seatId: string,
  worldId: string,
  study: StudyDefinition,
): Promise<Partner> {
  const others = await db.execute<{
    ending: string | null;
    away_until: string | null;
    stage_key: string | null;
  }>(sql`
    select p.ending, s.stage_key,
      to_char(
        (p.away_since + ${`${study.dropout.graceSeconds} seconds`}::interval) at time zone 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
      ) as away_until
    from participants p join seats s on s.id = p.seat_id
    where s.world_id = ${worldId} and s.id <> ${seatId} and p.launch_id is not null`);
  if (others.length === 0 || !(await chatAhead(db, worldId, study))) return { state: "here" };
  if (others.some((other) => ["dropped", "left", "declined"].includes(other.ending ?? ""))) {
    return { state: "gone" };
  }
  const links = new Set(
    study.flow.filter((stage) => stage.step === "link").map((stage) => stage.key),
  );
  const away = others
    // Someone out at a survey is away on purpose.
    .filter((other) => other.away_until && !links.has(other.stage_key ?? ""))
    .map((other) => other.away_until as string)
    .toSorted();
  return away[0] ? { state: "away", until: away[0] } : { state: "here" };
}

/**
 * The study's rule for everyone else, once someone has left a world that still had a chat ahead
 * of it. With `end`, their part ends as `partner-left` and any chat under way is stopped. With
 * `{ goTo }`, any chat under way is stopped and each of them is sent on to that stage, where
 * they're told their partner left, and finish from there. With `continue`, they carry on. In
 * every case they're told to look again.
 */
export async function applyRule(
  tx: Transaction,
  worldId: string,
  study: StudyDefinition,
  cause: string,
): Promise<void> {
  if (study.dropout.others === "end") {
    const others = await tx
      .select({ id: participants.id })
      .from(participants)
      .innerJoin(seats, eq(seats.id, participants.seatId))
      .where(and(eq(seats.worldId, worldId), isNull(participants.ending)));
    for (const other of others) {
      if (other.id !== cause) await endSession(tx, other.id, "partner-left");
    }
    await stopChats(tx, worldId, "dropout");
    // The one who went may have answered everything; the others, ended now, can't any more.
    const [went] = await tx
      .select({ ending: participants.ending })
      .from(participants)
      .where(eq(participants.id, cause));
    if (went?.ending === "dropped" || went?.ending === "left" || went?.ending === "declined") {
      await noteIncomplete(tx, worldId, went.ending);
    }
  }
  if (typeof study.dropout.others === "object") {
    // Stopped here as well as in each move, so a chat under way ends even when nobody is left
    // to move. A second stop finds nothing open.
    await stopChats(tx, worldId, "dropout");
    // Each seat still taking part goes on to the named stage. One already there or past it, as
    // after a report a moment before, stays where it is.
    for (const seatId of await stayingSeats(tx, worldId)) {
      await moveTo(tx, await placeOf(tx, seatId), study.dropout.others.goTo, "partner-left");
    }
  }
  const touched = await tx
    .update(seats)
    .set({ flowVersion: sql`${seats.flowVersion} + 1` })
    .where(eq(seats.worldId, worldId))
    .returning({ id: seats.id, stageKey: seats.stageKey });
  for (const seat of touched) await announce(tx, { kind: "flow", worldId, seatId: seat.id });
  if (study.dropout.others === "continue") {
    // Anyone waiting for the one who went to start a chat together can start without them.
    const waiting = touched.find((seat) =>
      study.flow.some((stage) => stage.key === seat.stageKey && stage.step === "activity"),
    );
    const stage = study.flow.find((candidate) => candidate.key === waiting?.stageKey);
    if (waiting && stage?.step === "activity") {
      await arriveAt(tx, await placeOf(tx, waiting.id), stage);
    }
  }
}

interface Absent extends Record<string, unknown> {
  id: string;
  launch_id: string;
  seat_id: string | null;
  world_id: string | null;
  away_s: number;
}

/**
 * Ends, as `dropped`, everyone who has been away longer than their study's grace period while
 * they were being waited for: in the lobby, or in a world that still has a chat ahead of it.
 * Then the study's rule is applied to the others. Where the study sets `dropout.awaySeconds`,
 * someone in a seat who has been away that long outside a chat is ended too, so that their world
 * can be replaced; nobody is waiting on them, so the others aren't touched. Returns how many
 * were dropped.
 */
export async function endAbsences(db: Database): Promise<number> {
  const absent = await db.execute<Absent>(sql`
    select p.id, p.launch_id, p.seat_id, s.world_id,
      extract(epoch from clock_timestamp() - p.away_since)::float as away_s
    from participants p left join seats s on s.id = p.seat_id
    where p.away_since is not null and p.ending is null and p.launch_id is not null
      and p.away_since <= clock_timestamp() - interval '5 seconds'
      and (p.seat_id is not null or p.waiting_since is not null)`);
  let dropped = 0;
  for (const person of absent) {
    try {
      const study = await studyOfLaunch(db, person.launch_id);
      // The shorter of the two limits: `drop` decides which one applies, once it has the locks.
      if (
        person.away_s < Math.min(study.dropout.graceSeconds, study.dropout.awaySeconds ?? Infinity)
      ) {
        continue;
      }
      if (await drop(db, person, study)) dropped += 1;
    } catch (error) {
      // One person who can't be dropped mustn't keep everyone else's partner waiting.
      console.error(`Ending an absence failed: ${describeError(error)}`);
    }
  }
  return dropped;
}

function drop(db: Database, person: Absent, study: StudyDefinition): Promise<boolean> {
  const { graceSeconds, awaySeconds } = study.dropout;
  return db.transaction(async (tx) => {
    // The lock that matching takes, or the one every change to a world's flow takes, so they
    // can't be matched, or moved on, while this decides. The world before any of its seats.
    if (person.world_id) {
      await tx.execute(sql`select id from worlds where id = ${person.world_id} for update`);
    } else {
      await tx.execute(sql`select id from launches where id = ${person.launch_id} for update`);
    }
    // Read again now the lock is held. Coming back clears `awaySince`, and waits here for this
    // row if it comes at the same moment.
    const [still] = await tx
      .select({
        seatId: participants.seatId,
        stageKey: seats.stageKey,
        awayS: sql<number>`extract(epoch from clock_timestamp() - ${participants.awaySince})::float`,
      })
      .from(participants)
      .leftJoin(seats, eq(seats.id, participants.seatId))
      .where(
        and(
          eq(participants.id, person.id),
          isNull(participants.ending),
          // Away for at least the shorter limit; which one applies is decided below.
          sql`${participants.awaySince} <= clock_timestamp() - ${`${Math.min(graceSeconds, awaySeconds ?? Infinity)} seconds`}::interval`,
        ),
      )
      .for("update", { of: participants });
    if (!still) return false;

    if (!still.seatId || !person.world_id) {
      // In the lobby. If they were matched while this waited, they're in a world now, and the
      // next look deals with them there.
      if (still.seatId || still.awayS < graceSeconds) return false;
      if (!(await endSession(tx, person.id, "dropped"))) return false;
      await tx
        .update(participants)
        .set({ flowVersion: sql`${participants.flowVersion} + 1` })
        .where(eq(participants.id, person.id));
      await announce(tx, { kind: "person", participantId: person.id });
      return true;
    }

    const stage = study.flow.find((candidate) => candidate.key === still.stageKey);
    // Out at a survey on purpose: never dropped, by either limit.
    if (stage?.step === "link") return false;
    if (!(await chatAhead(tx, person.world_id, study))) {
      return dropOutsideChat(tx, person, study, stage, still.awayS);
    }
    // Waited for: the grace period applies, whatever the limit outside chats is.
    if (still.awayS < graceSeconds) return false;
    if (!(await endSession(tx, person.id, "dropped"))) return false;
    // Before the rule, so a world they leave unfinished is recorded as left by a dropout, not
    // by the moves the rule makes.
    await noteIncomplete(tx, person.world_id, "dropped");
    await applyRule(tx, person.world_id, study, person.id);
    return true;
  });
}

/**
 * Whether this seat has answered every stage its world's cell requires for a world to count, or
 * the study requires none. The limit exists so a pair that can't become complete is replaced;
 * someone who has answered everything has nothing left to give, and dropping them replaces
 * nothing and costs them the debrief, their partner's notes and their completion code. A stage
 * is answered when the seat has an answer stored for it, as in `noteIncomplete`. Read inside the
 * caller's transaction, under the locks it already holds.
 */
async function answeredEverythingRequired(
  tx: Transaction,
  worldId: string,
  seatId: string,
  study: StudyDefinition,
): Promise<boolean> {
  const [world] = await tx
    .select({ cellKey: worlds.cellKey, cell: worlds.cell })
    .from(worlds)
    .where(eq(worlds.id, worldId));
  if (!world) return false;
  const required = completeStages(study, { key: world.cellKey, levels: world.cell });
  if (required === null || required.length === 0) return true;
  const given = await tx
    .selectDistinct({ stageKey: answers.stageKey })
    .from(answers)
    .where(and(eq(answers.seatId, seatId), inArray(answers.stageKey, required)));
  return required.every((stage) => given.some((row) => row.stageKey === stage));
}

/**
 * The limit outside chats: someone in a seat, on a stage that isn't a chat, a link or the end,
 * who has been away at least `dropout.awaySeconds`, and whom nobody is waiting for. They end as
 * `dropped`, and their world is replaced if it can't be complete now. Someone who has answered
 * every stage their cell requires is left alone. The others carry on where
 * they are: the study's rule for a partner who left is for people waiting in a chat, and would
 * end them or move them back. Only they are shown anything new. Called with the world's lock
 * held and the person's row locked. Returns whether they were dropped.
 */
async function dropOutsideChat(
  tx: Transaction,
  person: Absent,
  study: StudyDefinition,
  stage: StudyDefinition["flow"][number] | undefined,
  awayS: number,
): Promise<boolean> {
  const limit = study.dropout.awaySeconds;
  if (limit === undefined || awayS < limit || !person.world_id || !person.seat_id) return false;
  if (stage?.step === "activity" || stage?.step === "link" || stage?.step === "end") return false;
  if (await answeredEverythingRequired(tx, person.world_id, person.seat_id, study)) return false;
  if (!(await endSession(tx, person.id, "dropped"))) return false;
  await noteIncomplete(tx, person.world_id, "dropped");
  await tx
    .update(seats)
    .set({ flowVersion: sql`${seats.flowVersion} + 1` })
    .where(eq(seats.id, person.seat_id));
  await announce(tx, { kind: "flow", worldId: person.world_id, seatId: person.seat_id });
  return true;
}

/**
 * Leave the study: ends someone's part as `left`, from wherever they are. In a world that still
 * has a chat ahead of it, the study's rule is applied to the others at once, with no grace
 * period: they chose to go. It isn't withdrawal, and nothing they did is removed. Returns false
 * for someone whose part was already over.
 */
export async function leaveStudy(db: Database, participantId: string): Promise<boolean> {
  const [person] = await db
    .select({ launchId: participants.launchId })
    .from(participants)
    .where(eq(participants.id, participantId));
  if (!person) throw new Error(`There's no participant ${participantId}.`);
  // Matched while this waited for the launch's lock: tried again, now in a seat. A seat is never
  // taken away, so that happens at most once.
  for (;;) {
    const left = await leaveOnce(db, participantId, person.launchId);
    if (left !== "matched") return left;
  }
}

async function leaveOnce(
  db: Database,
  participantId: string,
  launchId: string | null,
): Promise<boolean | "matched"> {
  return db.transaction(async (tx) => {
    const where = () =>
      tx
        .select({ seatId: participants.seatId, worldId: seats.worldId })
        .from(participants)
        .leftJoin(seats, eq(seats.id, participants.seatId))
        .where(eq(participants.id, participantId));
    let [now] = await where();
    if (now?.worldId) {
      // In a seat: nobody can match them again, so the world's lock is enough. The launch's
      // isn't taken. The lock order is in ADR 29 ("Lock order").
      await tx.execute(sql`select id from worlds where id = ${now.worldId} for update`);
    } else if (launchId) {
      // Not in a seat yet: the launch's lock, so they can't be matched while this decides.
      await tx.execute(sql`select id from launches where id = ${launchId} for update`);
      [now] = await where();
      if (now?.seatId) return "matched";
    }
    if (!(await endSession(tx, participantId, "left"))) return false;

    if (!now?.seatId || !now.worldId) {
      await tx
        .update(participants)
        .set({ flowVersion: sql`${participants.flowVersion} + 1` })
        .where(eq(participants.id, participantId));
      await announce(tx, { kind: "person", participantId });
      return true;
    }
    await noteIncomplete(tx, now.worldId, "left");
    const study = launchId ? await studyOfLaunch(tx, launchId) : null;
    if (study && (await chatAhead(tx, now.worldId, study))) {
      await applyRule(tx, now.worldId, study, participantId);
    } else {
      // Nobody was waiting on them: only they are shown anything new.
      await tx
        .update(seats)
        .set({ flowVersion: sql`${seats.flowVersion} + 1` })
        .where(eq(seats.id, now.seatId));
      await announce(tx, { kind: "flow", worldId: now.worldId, seatId: now.seatId });
    }
    return true;
  });
}

/**
 * Puts right anything the moments of connecting and going missed: someone with no open
 * connection who isn't marked away (they never opened their page, or the note of their going
 * failed), and someone marked away who has one. Run on each copy's regular refresh. Someone
 * made within the last little while is left alone: they may be about to connect.
 */
export async function reconcileAway(db: Database): Promise<void> {
  const quiet = sql`${`${STALE_AFTER_MS} milliseconds`}::interval`;
  const marked = await db.execute<{ id: string; seat_id: string | null }>(sql`
    update participants p set away_since = clock_timestamp()
    where p.away_since is null and p.ending is null and p.launch_id is not null
      and p.agent is null and not p.scripted
      and p.created_at <= clock_timestamp() - ${quiet}
      and not exists (select 1 from connections c where c.participant_id = p.id and ${FRESH_C})
    returning p.id, p.seat_id`);
  for (const person of marked) {
    await recordEvent(db, {
      type: "participant.away",
      seatId: person.seat_id,
      participantId: person.id,
      payload: { participantId: person.id },
    });
    if (person.seat_id) await touchOthers(db, person.seat_id);
  }
  const cleared = await db.execute<{ id: string; seat_id: string | null; away_ms: number }>(sql`
    with was as (
      select p.id, p.away_since from participants p
      where p.away_since is not null
        and exists (select 1 from connections c where c.participant_id = p.id and ${FRESH_C})
      for update
    )
    update participants p set away_since = null
    from was where p.id = was.id
    returning p.id, p.seat_id,
      (extract(epoch from clock_timestamp() - was.away_since) * 1000)::int as away_ms`);
  for (const person of cleared) {
    await recordEvent(db, {
      type: "participant.back",
      seatId: person.seat_id,
      participantId: person.id,
      payload: { participantId: person.id, awayMs: Math.max(0, person.away_ms) },
    });
    if (person.seat_id) await touchOthers(db, person.seat_id);
  }
}

/**
 * Run when a copy of the server starts. Anyone marked away with no open connection is marked
 * away from now. After every copy has been stopped longer than the grace period, the first to
 * start would otherwise drop everyone who was connected when they stopped, before their apps
 * could reconnect. A copy starting beside others that are running changes almost nothing.
 */
export async function freshGrace(db: Database): Promise<void> {
  await db.execute(sql`
    update participants p set away_since = clock_timestamp()
    where p.away_since is not null and p.ending is null
      and not exists (select 1 from connections c where c.participant_id = p.id and ${FRESH_C})`);
}
