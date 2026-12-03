import { cellAt, lobbyOf, type StudyDefinition } from "@eutropia/core";
import {
  createWorld,
  type Database,
  launches,
  participants,
  recordEvent,
  type Transaction,
} from "@eutropia/db";
import { spentUsd } from "@eutropia/models";
import { and, eq, isNull, sql } from "drizzle-orm";
import { inTurn } from "./enter.ts";
import { afterLobby, putOn, putOnTold } from "./flow/advance.ts";
import { endSession } from "./flow/endings.ts";
import { studyOfLaunch } from "./flow/person.ts";
import { announce } from "./hub.ts";
import { placeOf } from "./place.ts";
import { FRESH_C } from "./presence.ts";
import { markTaken, oldestWaiting } from "./replace.ts";
import { describeError } from "./report.ts";

interface Waiting extends Record<string, unknown> {
  id: string;
  waited_ms: number;
}

/** One waiting person, as matching sees them. */
function waitingAmong(db: Database | Transaction, participantId: string) {
  return db.execute<Waiting>(sql`
    select p.id,
      (extract(epoch from clock_timestamp() - p.waiting_since) * 1000)::int as waited_ms
    from participants p where p.id = ${participantId}`);
}

/**
 * The people of a launch who can be matched now, longest wait first: in the lobby, with no seat
 * and no ending, and with their page open. Someone whose page isn't open isn't there to be
 * anyone's partner.
 */
function waitingIn(db: Database | Transaction, launchId: string, limit: number) {
  return db.execute<Waiting>(sql`
    select p.id,
      (extract(epoch from clock_timestamp() - p.waiting_since) * 1000)::int as waited_ms
    from participants p
    where p.launch_id = ${launchId}
      and p.waiting_since is not null and p.seat_id is null and p.ending is null
      and exists (select 1 from connections c where c.participant_id = p.id and ${FRESH_C})
    order by p.waiting_since, p.id
    limit ${limit}`);
}

/** The seats of a study that people fill. The rest are always an AI's. */
function peopleSeats(study: StudyDefinition) {
  return study.seats.filter((seat) => !seat.agent);
}

/**
 * Makes one world of a launch, under its lock. If an incomplete world is waiting to be replaced,
 * the oldest, the new world takes its cell and takes no position: the list printed at launch
 * stays as it was. Otherwise it's made at the next position, in that position's cell. A world
 * where an AI stands in for a missing person never takes a replacement: a replacement is a world
 * of people, as the one it replaces was.
 */
async function makeWorld(
  tx: Transaction,
  study: StudyDefinition,
  launch: { id: string; versionId: string; seed: number; nextPosition: number },
  fallback: boolean,
) {
  const waiting = fallback ? null : await oldestWaiting(tx, launch.id);
  if (waiting) {
    // The new world's key to the one it replaces takes `key share` on that world's row, so this
    // waits, holding the launch, for any change to that world's flow under way. That change never
    // waits for the launch in turn: the only thing that waits on a launch while holding a world is
    // `noteIncomplete`'s insert, and for a world whose replacement already exists it inserts
    // nothing, so its key to the launch is never checked.
    const world = await createWorld(tx, launch.versionId, {
      launchId: launch.id,
      position: null,
      replacesWorldId: waiting.replacedWorldId,
      cell: waiting.cell,
    });
    await markTaken(tx, waiting, world.worldId);
    return world;
  }
  const position = launch.nextPosition;
  await tx
    .update(launches)
    .set({ nextPosition: position + 1 })
    .where(eq(launches.id, launch.id));
  return createWorld(tx, launch.versionId, {
    launchId: launch.id,
    position,
    cell: cellAt(study, launch.seed, position),
  });
}

/**
 * Makes one world of a launch, under its lock, as `makeWorld` does, and fills it: the people in
 * the people's seats in the study's order, and an AI in every other seat. Then moves every seat to
 * the stage after the lobby, or, for a person with an AI partner, to the page that tells them so
 * first.
 */
async function fillWorld(
  tx: Transaction,
  study: StudyDefinition,
  launch: { id: string; versionId: string; seed: number; nextPosition: number },
  people: Waiting[],
  /** The AI for a seat no person takes: the seat's own, or the lobby's fallback. */
  aiFor: (seat: { key: string; agent?: string | undefined }) => string,
  reason: "seat" | "fallback",
): Promise<void> {
  const world = await makeWorld(tx, study, launch, reason === "fallback");
  const seatOf = (key: string) => {
    const seat = world.seats.find((candidate) => candidate.key === key);
    if (!seat) throw new Error(`A new world has no seat ${key}.`);
    return seat;
  };

  const humanKeys = peopleSeats(study).map((seat) => seat.key);
  const filled = new Set<string>();
  for (const [index, person] of people.entries()) {
    const key = humanKeys[index];
    if (!key) throw new Error("More people than seats for people.");
    const seat = seatOf(key);
    filled.add(key);
    await tx
      .update(participants)
      .set({ seatId: seat.seatId, waitingSince: null })
      .where(eq(participants.id, person.id));
    await recordEvent(tx, {
      type: "seat.filled",
      worldId: world.worldId,
      seatId: seat.seatId,
      participantId: person.id,
      payload: { participantId: person.id },
    });
    await recordEvent(tx, {
      type: "lobby.matched",
      worldId: world.worldId,
      seatId: seat.seatId,
      participantId: person.id,
      payload: { participantId: person.id, waitedMs: person.waited_ms },
    });
  }
  let withAi = false;
  for (const studySeat of study.seats) {
    if (filled.has(studySeat.key)) continue;
    const seat = seatOf(studySeat.key);
    const agent = aiFor(studySeat);
    const [ai] = await tx
      .insert(participants)
      .values({ launchId: launch.id, seatId: seat.seatId, agent })
      .returning({ id: participants.id });
    if (!ai) throw new Error("The AI wasn't saved.");
    withAi = true;
    await recordEvent(tx, {
      type: "agent.joined",
      worldId: world.worldId,
      seatId: seat.seatId,
      participantId: ai.id,
      payload: { participantId: ai.id, agent, reason: studySeat.agent ? "seat" : reason },
    });
  }

  // Everyone is in before anyone is moved on, so a chat that starts together finds them all.
  const told = withAi && study.tellings.partnerIsAgent === "shown";
  const next = afterLobby(study);
  for (const seat of world.seats) {
    const place = await placeOf(tx, seat.seatId);
    if (told && filled.has(seat.key)) await putOnTold(tx, place);
    else await putOn(tx, place, next);
  }
  // Their connections have no seat yet. This is what tells them to take it.
  for (const person of people) await announce(tx, { kind: "person", participantId: person.id });
}

/**
 * Makes worlds out of the people waiting in a launch's lobby, for as long as there are enough of
 * them: first come, first matched. A seat the study gives to an AI needs nobody.
 *
 * A world is made only here and when a wait runs out, always under the launch's row lock, so no
 * two copies of the server ever match the same person. Returns how many worlds it made.
 */
export function matchLaunch(db: Database, launchId: string): Promise<number> {
  return inTurn(async () => {
    const study = await studyOfLaunch(db, launchId);
    const size = peopleSeats(study).length;

    let made = 0;
    for (;;) {
      // A look without the lock first: most of the time there aren't enough people yet.
      if ((await waitingIn(db, launchId, size)).length < size) return made;

      const matched = await db.transaction(async (tx) => {
        const [launch] = await tx
          .select()
          .from(launches)
          .where(eq(launches.id, launchId))
          .for("update");
        if (!launch) throw new Error(`There's no launch ${launchId}.`);
        const people = await waitingIn(tx, launchId, size);
        if (people.length < size) return false;
        await fillWorld(tx, study, launch, people, (seat) => seat.agent ?? "", "seat");
        return true;
      });
      if (!matched) return made;
      made += 1;
    }
  });
}

/** Tries to match the launch someone is waiting in, if they are waiting. */
export async function matchFor(db: Database, participantId: string): Promise<void> {
  const [person] = await db
    .select({ launchId: participants.launchId, waitingSince: participants.waitingSince })
    .from(participants)
    .where(eq(participants.id, participantId));
  if (person?.launchId && person.waitingSince) await matchLaunch(db, person.launchId);
}

interface Overdue extends Record<string, unknown> {
  id: string;
  launch_id: string;
  waited_s: number;
}

/**
 * Lets go of everyone who has waited their lobby's whole limit and is still there: their part
 * ends as `no-partner`. It takes the launch's lock, as matching does, so nobody is both matched
 * and let go. Someone whose page isn't open isn't let go this way: they went away, which is a
 * different ending. Returns how many it let go.
 */
export async function endWaits(db: Database): Promise<number> {
  const overdue = await db.execute<Overdue>(sql`
    select p.id, p.launch_id,
      extract(epoch from clock_timestamp() - p.waiting_since)::float as waited_s
    from participants p
    where p.waiting_since is not null and p.seat_id is null and p.ending is null
      and p.launch_id is not null
      and p.waiting_since <= clock_timestamp() - interval '10 seconds'
      and exists (select 1 from connections c where c.participant_id = p.id and ${FRESH_C})`);
  let ended = 0;
  for (const person of overdue) {
    try {
      if (await letGo(db, person)) ended += 1;
    } catch (error) {
      // One person who can't be let go mustn't keep everyone else waiting.
      console.error(`Ending a wait failed: ${describeError(error)}`);
    }
  }
  return ended;
}

async function letGo(db: Database, person: Overdue): Promise<boolean> {
  const study = await studyOfLaunch(db, person.launch_id);
  const lobby = lobbyOf(study).stage;
  if (person.waited_s < lobby.waitSeconds) return false;
  const [owner] = await db
    .select({ studyId: launches.studyId })
    .from(launches)
    .where(eq(launches.id, person.launch_id));
  // Where the study allows it, and can still afford it, an AI takes the other seats.
  const fallback = lobby.fallback === "agent" ? lobby.agent : undefined;
  const canAfford =
    fallback !== undefined &&
    owner !== undefined &&
    (await spentUsd(db, owner.studyId)) < (study.spending?.limitUsd ?? 0);

  return db.transaction(async (tx) => {
    const [launch] = await tx
      .select()
      .from(launches)
      .where(eq(launches.id, person.launch_id))
      .for("update");
    if (!launch) throw new Error(`There's no launch ${person.launch_id}.`);
    // Read again now the lock is held: they may have been matched while this waited for it.
    const [still] = await tx
      .select({ id: participants.id })
      .from(participants)
      .where(
        and(
          eq(participants.id, person.id),
          isNull(participants.seatId),
          isNull(participants.ending),
          sql`${participants.waitingSince} <= clock_timestamp() - ${`${lobby.waitSeconds} seconds`}::interval`,
        ),
      );
    if (!still) return false;
    if (fallback && canAfford) {
      const [waiting] = await waitingAmong(tx, person.id);
      if (!waiting) return false;
      await fillWorld(tx, study, launch, [waiting], (seat) => seat.agent ?? fallback, "fallback");
      return true;
    }
    if (!(await endSession(tx, person.id, "no-partner"))) return false;
    await tx
      .update(participants)
      .set({ flowVersion: sql`${participants.flowVersion} + 1` })
      .where(eq(participants.id, person.id));
    await announce(tx, { kind: "person", participantId: person.id });
    return true;
  });
}

/**
 * One look at every lobby: lets go of people whose wait has run out, then matches whoever is
 * left. Matching also happens the moment someone reaches a lobby. This catches what that
 * misses: people who reached it on another copy, or came back to it.
 */
export async function sweepLobbies(db: Database): Promise<void> {
  await endWaits(db);
  const withPeople = await db
    .selectDistinct({ launchId: participants.launchId })
    .from(participants)
    .where(sql`${participants.waitingSince} is not null`);
  for (const { launchId } of withPeople) {
    if (!launchId) continue;
    try {
      await matchLaunch(db, launchId);
    } catch (error) {
      // One lobby that can't be matched mustn't stop the others.
      console.error(`Matching a lobby failed: ${describeError(error)}`);
    }
  }
}
