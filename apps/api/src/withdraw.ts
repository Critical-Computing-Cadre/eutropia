import { bonusSources } from "@eutropia/core";
import {
  askToWithdraw,
  BY_PARTICIPANT,
  type Database,
  participants,
  recordEvent,
  type Transaction,
} from "@eutropia/db";
import { eq, sql } from "drizzle-orm";
import { answeredAny } from "./bonuses/ledger.ts";
import { inWorld, moveOn, Refused } from "./flow/advance.ts";
import { studyOfLaunch } from "./flow/person.ts";
import { describeError } from "./report.ts";

/** How many people one beat overwrites, at most. The rest wait for the next beat. */
const PEOPLE_A_BEAT = 20;

/**
 * The withdraw button on the study's withdraw page: asks to withdraw what this person wrote, and
 * moves them on, as keeping does. Refused anywhere but the withdraw page they're on.
 */
export async function withdrawFrom(
  db: Database,
  seatId: string,
  stageKey: string,
  who: string,
): Promise<void> {
  await inWorld(
    db,
    seatId,
    async (tx, place, stage) => {
      if (stage?.key !== stageKey || stage.step !== "withdraw") {
        throw new Refused("This stage doesn't offer withdrawal.");
      }
      await askToWithdraw(tx, { participantId: who, by: BY_PARTICIPANT });
      await moveOn(tx, place, stage);
    },
    who,
  );
}

/** How many waiting people one beat looks at. Waiting is rare: these are people who withdrew. */
const LOOKED_AT_A_BEAT = 500;

/**
 * Overwrites what everyone who asked to withdraw wrote, for those it's safe for now: their session
 * is over, nothing in their world is still on its way to a model, and their world either can never
 * be owed a bonus or has had its bonuses worked out. Returns how many people it withdrew.
 *
 * Everyone waiting is looked at, and only those ready now take the beat's places, so people
 * waiting on a partner who hasn't finished can't hold up those who are ready.
 */
export async function withdrawSweep(db: Database): Promise<number> {
  const waiting = await db.execute<{ id: string }>(sql`
    select id from participants
    where withdraw_asked_at is not null and withdrawn_at is null and ending is not null
    order by withdraw_asked_at, id
    limit ${LOOKED_AT_A_BEAT}`);
  let done = 0;
  for (const person of waiting) {
    if (done >= PEOPLE_A_BEAT) break;
    try {
      if (await withdraw(db, person.id)) done++;
    } catch (error) {
      // One person who can't be withdrawn now mustn't hold up everyone else.
      console.error(`Withdrawing ${person.id} failed: ${describeError(error)}`);
    }
  }
  return done;
}

/**
 * Whether anything in a world is still on its way to a model, or back: a job not yet done, or a
 * spell-check not yet settled. Its answer would write the words it was sent after the overwrite.
 */
async function modelsBusy(tx: Transaction, worldId: string): Promise<boolean> {
  const [row] = await tx.execute<{ busy: boolean }>(sql`
    select (
      exists (
        select 1 from model_jobs j join seats s on s.id = j.seat_id
        where s.world_id = ${worldId} and j.done_at is null)
      or exists (
        select 1 from mediations m
        join messages ms on ms.id = m.message_id
        join seats s on s.id = ms.from_seat_id
        where s.world_id = ${worldId} and m.status = 'pending')
    ) as busy`);
  return row?.busy ?? false;
}

/**
 * Whether a world might still be owed a bonus: every seat is held by a person who either finished
 * or hasn't ended yet, the world was never cut short, nothing is in the ledger yet, and someone
 * answered a question the bonus is paid from. The ledger's own rule (`oweBonuses`), widened to
 * sessions still going.
 */
async function mightBeOwed(tx: Transaction, worldId: string, launchId: string): Promise<boolean> {
  const study = await studyOfLaunch(tx, launchId);
  if (!study.bonuses) return false;
  const id = sql`${worldId}::uuid`;
  const [row] = await tx.execute<{ owed: boolean }>(sql`
    select (
      not exists (
        select 1 from seats s left join participants p on p.seat_id = s.id
        where s.world_id = ${id}
          and (p.id is null or p.agent is not null or p.scripted
            or (p.ending is not null and p.ending <> 'finished')))
      and not exists (select 1 from ledger g where g.world_id = ${id})
      and not exists (select 1 from replacements r where r.replaced_world_id = ${id})
      and not exists (
        select 1 from events e where e.world_id = ${id} and e.type = 'seat.moved')
      and ${answeredAny(id, bonusSources(study))}
    ) as owed`);
  return row?.owed ?? false;
}

/**
 * Overwrites one person's words, if it's safe to now. Under the world's lock, taken first as
 * everywhere else (ADR 29), so the ledger can't be drawing from their answers at the same moment.
 * Text becomes empty, JSON becomes `null`, a drawing's points become `[]`. What stays: that each
 * thing existed, and when; each message's length; rounds, scores and checks' right or wrong.
 */
function withdraw(db: Database, participantId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [person] = await tx.execute<{
      seat_id: string | null;
      world_id: string | null;
      launch_id: string | null;
    }>(sql`
      select p.seat_id, s.world_id, p.launch_id
      from participants p left join seats s on s.id = p.seat_id
      where p.id = ${participantId}`);
    if (!person) return false;
    const { seat_id: seatId, world_id: worldId, launch_id: launchId } = person;
    if (worldId) await tx.execute(sql`select id from worlds where id = ${worldId} for update`);
    const [still] = await tx.execute<{ ok: boolean }>(sql`
      select withdraw_asked_at is not null and withdrawn_at is null and ending is not null as ok
      from participants where id = ${participantId} for update`);
    if (!still?.ok) return false;
    if (worldId && launchId && (await mightBeOwed(tx, worldId, launchId))) return false;
    if (worldId && (await modelsBusy(tx, worldId))) return false;

    const rows: Record<string, number> = {};
    const count = async (table: string, query: ReturnType<typeof sql>) => {
      const changed = await tx.execute(query);
      rows[table] = (rows[table] ?? 0) + changed.count;
    };
    await count(
      "answers",
      sql`update answers set value = 'null'::jsonb
        where participant_id = ${participantId}
          ${seatId ? sql`or seat_id = ${seatId}` : sql``}`,
    );
    await count(
      "reports",
      sql`update reports set text = '' where participant_id = ${participantId}`,
    );
    if (seatId) {
      // Each message's length is kept before its words go.
      await count(
        "messages",
        sql`update messages set chars = coalesce(chars, char_length(text)), text = ''
          where from_seat_id = ${seatId}`,
      );
      await count(
        "deliveries",
        sql`update deliveries set text = ''
          where message_id in (select id from messages where from_seat_id = ${seatId})`,
      );
      // A correction is their words changed, and a check's detail quotes them.
      await count(
        "mediations",
        sql`update mediations set proposed = null, matched = null, checks = null
          where message_id in (select id from messages where from_seat_id = ${seatId})`,
      );
      await count(
        "held_items",
        sql`update held_items set matched = null where from_seat_id = ${seatId}`,
      );
      await count(
        "strokes",
        sql`update strokes set points = '[]'::jsonb where seat_id = ${seatId}`,
      );
      await count("check_tries", sql`update check_tries set option = '' where seat_id = ${seatId}`);
      // Replies suggested to them were written from their chat, and are what they were shown.
      await count(
        "suggestions",
        sql`update suggestions set items = '[]'::jsonb where seat_id = ${seatId}`,
      );
      await count(
        "model_calls",
        sql`update model_calls set output = null where seat_id = ${seatId}`,
      );
    }
    if (worldId) {
      // Every call in their world was sent the chat, or a message of theirs, as input. Its
      // tokens, cost, timing and status stay.
      await count(
        "model_calls",
        sql`update model_calls set input = 'null'::jsonb where world_id = ${worldId}`,
      );
    }
    await tx
      .update(participants)
      .set({ withdrawnAt: sql`clock_timestamp()` })
      .where(eq(participants.id, participantId));
    await recordEvent(tx, {
      type: "withdrawal.done",
      participantId,
      ...(worldId ? { worldId } : {}),
      ...(seatId ? { seatId } : {}),
      payload: { participantId, rows },
    });
    return true;
  });
}
