import { randomInt } from "node:crypto";
import { type BonusSource, bonusSources } from "@eutropia/core";
import {
  answers,
  type Database,
  draws,
  ledger,
  participants,
  recordEvent,
  recordEvents,
  seats,
  type Transaction,
} from "@eutropia/db";
import { and, asc, eq, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { studyOfLaunch } from "../flow/person.ts";
import { describeError } from "../report.ts";

/** How many worlds one beat looks at, at most. The rest wait for the next beat. */
const WORLDS_A_BEAT = 20;

/** An answer to a split in cents: each row's key, and its cents. */
const splitSchema = z.record(z.string(), z.int().nonnegative());

/**
 * Works out what's owed to the people of each world that did the whole study, in a launch whose
 * study pays bonuses, and writes it in the ledger. For each stage a source is asked in, one seat's
 * split is drawn from the seats that answered it, and each person is owed their row of that
 * split: the `writer` rows to the person whose split it is, the `other` rows to everyone else. A
 * stage nobody answered owes nothing. Returns how many ledger rows it wrote.
 *
 * A world "did the whole study" when every seat is held by a person, not an AI, every one of them
 * finished, and the world was never cut short: it has no `replacements` row (it was noted
 * incomplete) and no `seat.moved` event (someone left, or reported, and the others were sent on).
 * A pair moved on by a report both finish, but their chat was cut short, and they're owed nothing.
 */
export async function oweBonuses(db: Database): Promise<number> {
  let written = 0;
  for (const world of await candidates(db)) {
    try {
      written += await oweWorld(db, world.id, world.launchId);
    } catch (error) {
      // One world that can't be worked out mustn't hold up everyone else's.
      console.error(`Working out the bonuses of world ${world.id} failed: ${describeError(error)}`);
    }
  }
  return written;
}

/**
 * The SQL that says a world did the whole study, with nothing owed yet. Read once without locks to
 * pick the worlds, and again under the world's lock before anything is written.
 */
function finishedAndUnowed(worldId: SQL) {
  return sql`
    exists (select 1 from seats s where s.world_id = ${worldId})
    and not exists (
      select 1 from seats s left join participants p on p.seat_id = s.id
      where s.world_id = ${worldId}
        and (p.id is null or p.agent is not null or p.scripted
          or p.ending is distinct from 'finished'))
    and not exists (select 1 from ledger g where g.world_id = ${worldId})
    and not exists (select 1 from replacements r where r.replaced_world_id = ${worldId})
    and not exists (
      select 1 from events e where e.world_id = ${worldId} and e.type = 'seat.moved')`;
}

/** Whether any seat of the world answered a source's question in one of its stages. */
export function answeredAny(worldId: SQL, sources: BonusSource[]) {
  const asked = sources.flatMap((source) =>
    source.stageKeys.map(
      (stageKey) => sql`(a.question_key = ${source.question} and a.stage_key = ${stageKey})`,
    ),
  );
  if (asked.length === 0) return sql`false`;
  return sql`exists (
    select 1 from answers a join seats s on s.id = a.seat_id
    where s.world_id = ${worldId} and (${sql.join(asked, sql` or `)}))`;
}

/**
 * Worlds that may be owed something, read without locks. Only worlds with an answer to pay from
 * are picked, so every world picked has rows written and isn't picked again: worlds with nothing
 * to pay can't fill the beat's places for ever.
 */
async function candidates(db: Database): Promise<{ id: string; launchId: string }[]> {
  const paying = await db.execute<{ id: string }>(sql`
    select l.id from launches l join study_versions v on v.id = l.version_id
    where jsonb_typeof(v.definition->'bonuses') = 'object'
    order by l.opened_at, l.id`);
  const found: { id: string; launchId: string }[] = [];
  for (const launch of paying) {
    const left = WORLDS_A_BEAT - found.length;
    if (left <= 0) break;
    const sources = bonusSources(await studyOfLaunch(db, launch.id));
    const worlds = await db.execute<{ id: string }>(sql`
      select w.id from worlds w
      where w.launch_id = ${launch.id}
        and ${finishedAndUnowed(sql`w.id`)}
        and ${answeredAny(sql`w.id`, sources)}
      order by w.created_at, w.id
      limit ${left}`);
    for (const world of worlds) found.push({ id: world.id, launchId: launch.id });
  }
  return found;
}

/**
 * Under the world's lock, checks again that it did the whole study and is owed nothing yet, then
 * draws and writes. The only lock taken is the world's `for update`, first; the inserts take key
 * shares on its seats, its people's rows and the launch. Nothing is written to a world with a
 * `replacements` row, so the lobby never waits on this world while this waits on the launch: the
 * argument for `noteIncomplete` in ADR 29 ("Lock order") holds here too.
 */
function oweWorld(db: Database, worldId: string, launchId: string): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select id from worlds where id = ${worldId} for update`);
    const [still] = await tx.execute<{ ok: boolean }>(
      sql`select ${finishedAndUnowed(sql`${worldId}::uuid`)} as ok`,
    );
    if (!still?.ok) return 0;
    const study = await studyOfLaunch(tx, launchId);
    if (!study.bonuses) return 0;

    const people = await tx
      .select({ seatId: seats.id, participantId: participants.id })
      .from(seats)
      .innerJoin(participants, eq(participants.seatId, seats.id))
      .where(eq(seats.worldId, worldId));
    let written = 0;
    for (const source of bonusSources(study)) {
      for (const stageKey of source.stageKeys) {
        written += await oweStage(tx, { worldId, launchId, stageKey, source, people });
      }
    }
    return written;
  });
}

interface Stage {
  worldId: string;
  launchId: string;
  stageKey: string;
  source: BonusSource;
  people: { seatId: string; participantId: string }[];
}

/** Draws a stage's split, or reads the one already drawn, and writes what each person is owed. */
async function oweStage(tx: Transaction, stage: Stage): Promise<number> {
  const { worldId, launchId, stageKey, source, people } = stage;
  const given = await tx
    .select({ seatId: answers.seatId, value: answers.value })
    .from(answers)
    .innerJoin(seats, eq(seats.id, answers.seatId))
    .where(
      and(
        eq(seats.worldId, worldId),
        eq(answers.stageKey, stageKey),
        eq(answers.questionKey, source.question),
      ),
    )
    .orderBy(asc(seats.key));
  if (given.length === 0) return 0;

  const draw = await drawFor(
    tx,
    worldId,
    stageKey,
    given.map((answer) => answer.seatId as string),
  );
  const drawn = given.find((answer) => answer.seatId === draw.seatId);
  // A stage drawn for another source's question, which the seat drawn didn't answer.
  if (!drawn) return 0;
  const split = splitSchema.safeParse(drawn.value);
  if (!split.success) {
    throw new Error(`The answer drawn for ${stageKey} in world ${worldId} isn't a split in cents.`);
  }
  const cents = (role: "writer" | "other") =>
    Object.entries(source.rows)
      .filter(([, owedTo]) => owedTo === role)
      .reduce((sum, [row]) => sum + (split.data[row] ?? 0), 0);

  const reason = `${source.question}:${stageKey}`;
  const owed = await tx
    .insert(ledger)
    .values(
      people.map((person) => ({
        launchId,
        worldId,
        participantId: person.participantId,
        reason,
        amountCents: cents(person.seatId === draw.seatId ? "writer" : "other"),
        drawId: draw.id,
      })),
    )
    .onConflictDoNothing({ target: [ledger.participantId, ledger.reason] })
    .returning({ participantId: ledger.participantId, amountCents: ledger.amountCents });
  const seatOf = new Map(people.map((person) => [person.participantId, person.seatId]));
  await recordEvents(
    tx,
    owed.map((row) => ({
      type: "bonus.owed" as const,
      worldId,
      seatId: seatOf.get(row.participantId) ?? null,
      participantId: row.participantId,
      payload: { participantId: row.participantId, reason, amountCents: row.amountCents },
    })),
  );
  return owed.length;
}

/**
 * The world's draw for a stage. Drawn once: if a run stopped after drawing, the draw it made is
 * read and used, never drawn again.
 */
async function drawFor(
  tx: Transaction,
  worldId: string,
  stageKey: string,
  seatIds: string[],
): Promise<{ id: string; seatId: string }> {
  const read = () =>
    tx
      .select({ id: draws.id, seatId: draws.seatId })
      .from(draws)
      .where(and(eq(draws.worldId, worldId), eq(draws.stageKey, stageKey)));
  const [drawn] = await read();
  if (drawn) return drawn;
  const [made] = await tx
    .insert(draws)
    .values({ worldId, stageKey, seatId: seatIds[randomInt(seatIds.length)] as string })
    .onConflictDoNothing({ target: [draws.worldId, draws.stageKey] })
    .returning({ id: draws.id, seatId: draws.seatId });
  if (made) {
    await recordEvent(tx, {
      type: "bonus.drawn",
      worldId,
      seatId: made.seatId,
      payload: { worldId, stage: stageKey, seat: made.seatId },
    });
    return made;
  }
  // Only another transaction holding this world's lock could have drawn it meanwhile.
  const [kept] = await read();
  if (!kept) throw new Error(`The draw for ${stageKey} in world ${worldId} went missing.`);
  return kept;
}
