import type { TeamRole } from "@eutropia/accounts";
import {
  type Database,
  flaggedWorlds,
  launches,
  mediations,
  messages,
  participants,
  prolificStatus,
  readDefinition,
  reports,
  seats,
  studies,
  teamMemberships,
  worlds,
} from "@eutropia/db";
import { spentUsd } from "@eutropia/models";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { MOST_TRIES, SPENT_STATUSES } from "../bonuses/pay.ts";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How many of a launch's worlds, and reports, the monitor shows: the newest. */
const SHOWN_WORLDS = 50;
const SHOWN_REPORTS = 20;
const SHOWN_FLAGGED = 50;

/** Every launch of the researcher's teams' studies, newest first, with their role on its team. */
export async function launchesFor(db: Database, researcherId: string) {
  const rows = await db
    .select({
      id: launches.id,
      studyId: launches.studyId,
      study: studies.name,
      code: launches.code,
      openedAt: launches.openedAt,
      closedAt: launches.closedAt,
      simulated: launches.simulated,
      role: teamMemberships.role,
    })
    .from(launches)
    .innerJoin(studies, eq(studies.id, launches.studyId))
    .innerJoin(teamMemberships, eq(teamMemberships.teamId, studies.teamId))
    .where(eq(teamMemberships.researcherId, researcherId))
    .orderBy(desc(launches.openedAt));
  const numbered = [];
  for (const row of rows) {
    numbered.push({
      ...row,
      open: row.closedAt === null,
      number: await launchNumber(db, row.id),
    });
  }
  return numbered;
}

/**
 * A launch's place among its study's launches, counting from 1. Compared in the database: a
 * JavaScript date drops the microseconds Postgres keeps.
 */
async function launchNumber(db: Database, launchId: string): Promise<number> {
  const [row] = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from launches l, launches me
    where me.id = ${launchId} and l.study_id = me.study_id and l.opened_at <= me.opened_at`);
  return row?.n ?? 0;
}

/**
 * A launch, if the researcher is on the team whose study it is, with their role. Null for any
 * other launch, or for something that isn't an id, so nobody learns another team's launches exist.
 */
export async function launchAccess(
  db: Database,
  researcherId: string,
  launchId: string,
): Promise<{ role: TeamRole; launch: typeof launches.$inferSelect; study: string } | null> {
  if (!UUID.test(launchId)) return null;
  const [row] = await db
    .select({ role: teamMemberships.role, launch: launches, study: studies.name })
    .from(launches)
    .innerJoin(studies, eq(studies.id, launches.studyId))
    .innerJoin(teamMemberships, eq(teamMemberships.teamId, studies.teamId))
    .where(and(eq(launches.id, launchId), eq(teamMemberships.researcherId, researcherId)));
  return row ?? null;
}

/**
 * What's happening in a launch now: how many people are where, how their parts ended, what the
 * study has spent on models, its newest worlds and who holds each seat, and the newest problems
 * reported. AIs are counted apart, and never among the people.
 */
export async function monitor(db: Database, launch: typeof launches.$inferSelect, study: string) {
  const definition = await readDefinition(db, launch.versionId);
  const person = and(
    eq(participants.launchId, launch.id),
    isNull(participants.agent),
    eq(participants.scripted, false),
  );
  const [starting, lobby, inWorlds, done, ais] = await Promise.all([
    db.$count(
      participants,
      and(
        person,
        isNull(participants.seatId),
        isNull(participants.waitingSince),
        isNull(participants.ending),
      ),
    ),
    db.$count(
      participants,
      and(
        person,
        isNull(participants.seatId),
        isNotNull(participants.waitingSince),
        isNull(participants.ending),
      ),
    ),
    db.$count(
      participants,
      and(person, isNotNull(participants.seatId), isNull(participants.ending)),
    ),
    db.$count(participants, and(person, isNotNull(participants.ending))),
    db.$count(
      participants,
      and(eq(participants.launchId, launch.id), isNotNull(participants.agent)),
    ),
  ]);
  const endingRows = await db
    .select({ ending: participants.ending, n: count() })
    .from(participants)
    .where(and(person, isNotNull(participants.ending)))
    .groupBy(participants.ending);

  // Newest first by when they were made: a world made in place of an incomplete one has no
  // position of its own.
  const newest = await db
    .select({
      id: worlds.id,
      position: worlds.position,
      cell: worlds.cellKey,
      createdAt: worlds.createdAt,
      replaced: sql<boolean>`exists (
        select 1 from replacements r where r.replaced_world_id = "worlds"."id")`,
    })
    .from(worlds)
    .where(eq(worlds.launchId, launch.id))
    .orderBy(desc(worlds.createdAt), desc(worlds.id))
    .limit(SHOWN_WORLDS);
  const replaces = await placesReplaced(
    db,
    newest.map((world) => world.id),
  );
  const seatRows =
    newest.length === 0
      ? []
      : await db
          .select({
            worldId: seats.worldId,
            key: seats.key,
            stage: seats.stageKey,
            prolificId: participants.externalId,
            agent: participants.agent,
            ending: participants.ending,
            awaySince: participants.awaySince,
          })
          .from(seats)
          .leftJoin(participants, eq(participants.seatId, seats.id))
          .where(
            inArray(
              seats.worldId,
              newest.map((world) => world.id),
            ),
          )
          .orderBy(asc(seats.key));

  // A world where someone ran out of tries at a check without a right answer.
  const flagged = await flaggedWorlds(
    db,
    newest.map((world) => world.id),
  );

  const reported = await db
    .select({
      at: reports.at,
      prolificId: participants.externalId,
      seat: seats.key,
      stage: reports.stageKey,
      text: reports.text,
    })
    .from(reports)
    .innerJoin(participants, eq(participants.id, reports.participantId))
    .leftJoin(seats, eq(seats.id, reports.seatId))
    .where(eq(reports.launchId, launch.id))
    .orderBy(desc(reports.at))
    .limit(SHOWN_REPORTS);

  // Messages a filter flagged or withheld. The text is shown as typed, because this is where a
  // researcher reviews it, as with reports.
  const flaggedMessages = await db
    .select({
      at: messages.sentAt,
      world: worlds.position,
      seat: seats.key,
      stage: messages.stageKey,
      text: messages.text,
      mediator: mediations.mediator,
      matched: mediations.matched,
      status: mediations.status,
    })
    .from(mediations)
    .innerJoin(messages, eq(messages.id, mediations.messageId))
    .innerJoin(seats, eq(seats.id, messages.fromSeatId))
    .innerJoin(worlds, eq(worlds.id, seats.worldId))
    .where(and(eq(worlds.launchId, launch.id), eq(mediations.kind, "filter")))
    .orderBy(desc(messages.sentAt))
    .limit(SHOWN_FLAGGED);

  // Notes for partners that a word list flagged or withheld, once each however many partners it
  // was held for. The words are shown as written, for review, as flagged messages are.
  const heldNotes = await db.execute<{
    id: string;
    at: string;
    world: number | null;
    seat: string;
    round: number | null;
    stage: string;
    text: string;
    matched: string[] | null;
    screen: "flagged" | "withheld";
  }>(sql`
    select * from (
      select distinct on (h.answer_id)
        h.id,
        to_char(h.made_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at,
        h.made_at, w.position as world, s.key as seat, h.round, h.stage_key as stage,
        a.value #>> '{}' as text, h.matched, h.screen
      from held_items h
      join answers a on a.id = h.answer_id
      join seats s on s.id = h.from_seat_id
      join worlds w on w.id = h.world_id
      where w.launch_id = ${launch.id} and h.screen is not null
      order by h.answer_id, h.made_at
    ) notes
    order by made_at desc
    limit ${SHOWN_FLAGGED}`);

  // The spell-check's health: settled rows by the state of the channel in the round each message
  // was sent in. A message outside any round has no state.
  const healthRows = await db.execute<{ state: string | null; status: string; n: number }>(sql`
    select r.state, md.status, count(*)::int as n
    from mediations md
    join messages m on m.id = md.message_id
    join seats s on s.id = m.from_seat_id
    join worlds w on w.id = s.world_id
    left join rounds r on r.world_id = w.id and r.stage_key = m.stage_key
    where w.launch_id = ${launch.id} and md.kind = 'spell-check' and md.status <> 'pending'
    group by r.state, md.status`);
  const byState = new Map<string | null, Record<string, number>>();
  for (const row of healthRows) {
    const counts = byState.get(row.state) ?? {};
    counts[row.status] = row.n;
    byState.set(row.state, counts);
  }
  const spellCheck = [...byState.entries()]
    .map(([state, c]) => {
      const settled = Object.values(c).reduce((a, b) => a + b, 0);
      const bad = (c.late ?? 0) + (c.failed ?? 0) + (c.rejected ?? 0);
      return {
        state,
        applied: c.applied ?? 0,
        unchanged: c.unchanged ?? 0,
        rejected: c.rejected ?? 0,
        late: c.late ?? 0,
        failed: c.failed ?? 0,
        overBudget: c["over-budget"] ?? 0,
        badPercent: Math.round((100 * bad) / settled),
      };
    })
    .toSorted((a, b) => (a.state ?? "").localeCompare(b.state ?? ""));

  return {
    bonuses: definition.bonuses ? await bonusesOf(db, launch, definition.bonuses.limitUsd) : null,
    launch: {
      id: launch.id,
      study,
      title: definition.title,
      number: await launchNumber(db, launch.id),
      code: launch.code,
      open: launch.closedAt === null,
      openedAt: launch.openedAt,
      closedAt: launch.closedAt,
      /** Made by `study simulate`: its people are simulated players, and nobody is paid. */
      simulated: launch.simulated,
    },
    counts: { starting, lobby, inWorlds, done, ais },
    endings: Object.fromEntries(endingRows.map((row) => [row.ending, row.n])),
    spending: {
      spentUsd: await spentUsd(db, launch.studyId),
      limitUsd: definition.spending?.limitUsd ?? null,
    },
    worlds: newest.map((world) => ({
      ...world,
      replaces: replaces.get(world.id) ?? null,
      flagged: flagged.has(world.id),
      seats: seatRows
        .filter((seat) => seat.worldId === world.id)
        .map((seat) => ({
          key: seat.key,
          stage: seat.stage,
          prolificId: seat.prolificId,
          ai: seat.agent !== null,
          ending: seat.ending,
          away: seat.awaySince !== null && seat.ending === null,
        })),
    })),
    reports: reported,
    spellCheck,
    flaggedMessages: flaggedMessages.map((row) => ({
      at: row.at,
      world: row.world,
      seat: row.seat,
      stage: row.stage,
      text: row.text,
      mediator: row.mediator,
      matched: row.matched ?? [],
      action: row.status === "withheld" ? ("withhold" as const) : ("flag" as const),
    })),
    heldNotes: heldNotes.map((row) => ({
      id: row.id,
      at: row.at,
      world: row.world,
      seat: row.seat,
      round: row.round,
      stage: row.stage,
      text: row.text,
      matched: row.matched ?? [],
      action: row.screen === "withheld" ? ("withhold" as const) : ("flag" as const),
    })),
  };
}

/**
 * For each of these worlds made in place of an incomplete one, the position it stands in for:
 * the position of the world it replaced, or, when that world was itself a replacement, of the
 * one before it, back to a world that has a position.
 */
async function placesReplaced(db: Database, worldIds: string[]): Promise<Map<string, number>> {
  if (worldIds.length === 0) return new Map();
  const rows = await db.execute<{ world_id: string; position: number }>(sql`
    with recursive back (world_id, position, replaces) as (
      select w.id, r.position, r.replaces_world_id
      from worlds w join worlds r on r.id = w.replaces_world_id
      where w.id in (${sql.join(
        worldIds.map((id) => sql`${id}`),
        sql`, `,
      )})
      union all
      select b.world_id, r.position, r.replaces_world_id
      from back b join worlds r on r.id = b.replaces
      where b.position is null
    )
    select world_id, position from back where position is not null`);
  return new Map(rows.map((row) => [row.world_id, row.position]));
}

/** How many payments the monitor lists as needing a person: the newest. */
const SHOWN_PAYMENTS = 50;

/**
 * A launch's bonuses, in cents (ADR 31): what the ledger says is owed, what's been paid, and
 * what's waiting to be; what the study has spent against its cap, Prolific's fees included, which
 * is the sum the payer checks; whether payments are paused; whether Prolific refused the token;
 * and each payment that's uncertain, failed or refused, newest first.
 */
async function bonusesOf(db: Database, launch: typeof launches.$inferSelect, limitUsd: number) {
  const [sums] = await db.execute<{ owed: number; paid: number; waiting: number }>(sql`
    select
      coalesce(sum(g.amount_cents), 0)::int as owed,
      coalesce(sum(g.amount_cents) filter (where p.status = 'paid'), 0)::int as paid,
      -- Not yet in a payment, or in one on its way, for a world that will still be tried.
      coalesce(sum(g.amount_cents) filter (
        where (g.payment_id is null or p.status in ('set-up', 'paying'))
          and (select count(*) from payments f
            where f.world_id = g.world_id and f.status in ('refused', 'failed')) < ${MOST_TRIES}
      ), 0)::int as waiting
    from ledger g left join payments p on p.id = g.payment_id
    where g.launch_id = ${launch.id}`);
  const [spent] = await db.execute<{ cents: number }>(sql`
    select coalesce(sum(p.total_cents), 0)::int as cents
    from payments p join launches l on l.id = p.launch_id
    where l.study_id = ${launch.studyId} and p.status in (${sql.join(
      SPENT_STATUSES.map((status) => sql`${status}`),
      sql`, `,
    )})`);
  const attention = await db.execute<{
    payment_id: string;
    world: number | null;
    status: string;
    problem: string | null;
    tries: number;
    at: string;
  }>(sql`
    select p.id as payment_id, w.position as world, p.status, p.problem,
      (select count(*)::int from payments f
        where f.world_id = p.world_id and f.status in ('refused', 'failed')) as tries,
      to_char(coalesce(p.failed_at, p.paying_at, p.created_at) at time zone 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
    from payments p join worlds w on w.id = p.world_id
    where p.launch_id = ${launch.id} and p.status in ('uncertain', 'failed', 'refused')
    order by p.created_at desc, p.id
    limit ${SHOWN_PAYMENTS}`);
  const [status] = await db
    .select({ at: prolificStatus.tokenRefusedAt })
    .from(prolificStatus)
    .where(eq(prolificStatus.key, "prolific"));
  return {
    owedCents: sums?.owed ?? 0,
    paidCents: sums?.paid ?? 0,
    waitingCents: sums?.waiting ?? 0,
    spentCents: spent?.cents ?? 0,
    // Whole cents, rounded down, as the payer reads the cap.
    capCents: Math.floor(limitUsd * 100 + 1e-6),
    paused: launch.paymentsPausedAt
      ? { at: launch.paymentsPausedAt, by: launch.paymentsPausedBy ?? "" }
      : null,
    tokenRefusedAt: status?.at ?? null,
    attention: attention.map((row) => ({
      paymentId: row.payment_id,
      world: row.world,
      status: row.status,
      problem: row.problem,
      tries: row.tries,
      at: row.at,
    })),
  };
}

/** Whether a role may download what people wrote. */
export const mayExport = (role: TeamRole): boolean => role === "owner" || role === "editor";

/** Whether a role may pause or resume a launch's payments: the same people who may export. */
export const mayPausePayments = (role: TeamRole): boolean => mayExport(role);
