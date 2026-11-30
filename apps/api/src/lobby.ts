import { cellAt, lobbyOf } from "@eutropia/core";
import {
  createWorld,
  type Database,
  launches,
  participants,
  recordEvent,
  type Transaction,
} from "@eutropia/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { inTurn } from "./enter.ts";
import { putOn } from "./flow/advance.ts";
import { endSession } from "./flow/endings.ts";
import { studyOfLaunch } from "./flow/person.ts";
import { announce } from "./hub.ts";
import { placeOf } from "./place.ts";
import { FRESH_C } from "./presence.ts";
import { describeError } from "./report.ts";

interface Waiting extends Record<string, unknown> {
  id: string;
  waited_ms: number;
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

/**
 * Makes worlds out of the people waiting in a launch's lobby, for as long as there are enough of
 * them: first come, first matched. Each world is made whole, in the next cell, with the people
 * put in its seats in the order the study lists them and moved to the stage after the lobby.
 *
 * A world is made only here, only when it's full, and only under the launch's row lock, so no
 * two copies of the server ever match the same person. Returns how many worlds it made.
 */
export function matchLaunch(db: Database, launchId: string): Promise<number> {
  return inTurn(async () => {
    const study = await studyOfLaunch(db, launchId);
    const size = study.seats.length;
    const lobby = lobbyOf(study);
    const next = study.flow[lobby.index + 1];
    if (!next) throw new Error(`The study ${study.name} has nothing after its lobby.`);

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

        const position = launch.nextPosition;
        await tx
          .update(launches)
          .set({ nextPosition: position + 1 })
          .where(eq(launches.id, launchId));
        const world = await createWorld(tx, launch.versionId, {
          launchId,
          position,
          cell: cellAt(study, launch.seed, position),
        });

        for (const [index, key] of study.seats.map((seat) => seat.key).entries()) {
          const person = people[index];
          const seat = world.seats.find((candidate) => candidate.key === key);
          if (!person || !seat) throw new Error("A new world didn't have a seat for everyone.");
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
        // Everyone is in before anyone is moved on, so a chat that starts together finds them all.
        for (const seat of world.seats) await putOn(tx, await placeOf(tx, seat.seatId), next);
        // Their connections have no seat yet. This is what tells them to take it.
        for (const person of people)
          await announce(tx, { kind: "person", participantId: person.id });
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
  const { waitSeconds } = lobbyOf(await studyOfLaunch(db, person.launch_id)).stage;
  if (person.waited_s < waitSeconds) return false;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select id from launches where id = ${person.launch_id} for update`);
    // Read again now the lock is held: they may have been matched while this waited for it.
    const [still] = await tx
      .select({ id: participants.id })
      .from(participants)
      .where(
        and(
          eq(participants.id, person.id),
          isNull(participants.seatId),
          isNull(participants.ending),
          sql`${participants.waitingSince} <= clock_timestamp() - ${`${waitSeconds} seconds`}::interval`,
        ),
      );
    if (!still || !(await endSession(tx, person.id, "no-partner"))) return false;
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
