import { randomUUID } from "node:crypto";
import path from "node:path";
import { cellAt, type StudyDefinition } from "@eutropia/core";
import {
  answers,
  events,
  importStudy,
  launches,
  launchStudy,
  participants,
  replacements,
  seats,
  worlds,
} from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { monitor } from "./admin/monitor.ts";
import { inWorld, putOn } from "./flow/advance.ts";
import { startServer } from "./server.ts";
import {
  connectWithSession,
  type EnteredBody,
  enterByStudy,
  type TestClient,
} from "./test-client.ts";
import { withNoDelay } from "./test-studies.ts";

const example = path.resolve(import.meta.dirname, "../../../studies/examples/map-task");
const GRACE = 5;

let t: TestDb;
let one: { url: string; close(): Promise<void> };
let two: { url: string; close(): Promise<void> };
const open: TestClient[] = [];

async function startCopy() {
  const server = await startServer({
    port: 0,
    databaseUrl: t.url,
    sweepMs: 100,
    refreshMs: 300,
  });
  return { url: `http://127.0.0.1:${server.port}`, close: server.close };
}

beforeAll(async () => {
  t = await withTestDb();
  one = await startCopy();
  two = await startCopy();
});
afterEach(() => {
  for (const client of open.splice(0)) client.close();
});
afterAll(async () => {
  await one.close();
  await two.close();
  await t.close();
});

interface Options {
  /** The cell the launch's first world gets. A seed is looked for that gives it. */
  first: string;
  /** Without `replace`, as a study frozen before step 4 is. */
  noReplace?: boolean;
}

/** The map-task example, launched with a seed whose first world is in the cell asked for. */
async function launched(options: Options) {
  const loaded = await loadStudy(example);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const { replace: _replace, ...study } = withNoDelay(loaded.study);
  // A study frozen before step 4 has no `replace`, and no cell names its complete stages.
  const design = study.design && {
    ...study.design,
    factors: study.design.factors.map((factor) => ({
      ...factor,
      levels: factor.levels.map(({ complete, ...level }) =>
        options.noReplace ? level : { ...level, complete },
      ),
    })),
  };
  const checked = parseStudy({
    ...study,
    design,
    ...(options.noReplace ? {} : { replace: loaded.study.replace }),
    name: `replace-${randomUUID()}`,
    dropout: { graceSeconds: GRACE, others: loaded.study.dropout.others },
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  let seed = 0;
  while (cellAt(checked.study, seed, 0).key !== options.first) seed += 1;
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test", seed });
  if (launch.status !== "launched") throw new Error("expected a launch");
  return { ...launch, study: checked.study };
}

type Launch = Awaited<ReturnType<typeof launched>>;

async function arrive(copy: { url: string }, code: string) {
  const id = `pid-${randomUUID()}`;
  const entered = await enterByStudy(copy.url, code, undefined, { pid: id });
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  const { session } = entered.body as EnteredBody;
  const client = await connectWithSession(copy.url, session);
  open.push(client);
  return { client, id };
}

const person = async (id: string) => {
  const [found] = await t.db.select().from(participants).where(eq(participants.externalId, id));
  if (!found) throw new Error("expected a participant");
  return found;
};

const worldOf = async (id: string) => {
  const { seatId } = await person(id);
  if (!seatId) throw new Error("expected a seat");
  const [seat] = await t.db.select().from(seats).where(eq(seats.id, seatId));
  const [world] = await t.db
    .select()
    .from(worlds)
    .where(eq(worlds.id, seat?.worldId ?? ""));
  if (!world) throw new Error("expected a world");
  return world;
};

type Person = Awaited<ReturnType<typeof arrive>> & { seatId: string };

interface Pair {
  study: StudyDefinition;
  worldId: string;
  a: Person;
  b: Person;
}

/** Two people, one on each copy, through consent and matched: on the page after the lobby. */
async function matched(l: Launch) {
  const a = await arrive(one, l.code);
  const b = await arrive(two, l.code);
  for (const who of [a, b]) {
    await who.client.waitForStage("consent", 5000);
    who.client.continueFrom("consent");
  }
  for (const who of [a, b]) await who.client.waitForStage("partner", 5000);
  return { a, b, world: await worldOf(a.id) };
}

/** A matched pair, past the partner page, the telling and the check, in the practice round. */
async function inPractice(l: Launch): Promise<Pair> {
  const { a, b, world } = await matched(l);
  for (const stage of ["partner", "channel-1"]) {
    for (const who of [a, b]) {
      await who.client.waitForStage(stage, 5000);
      who.client.continueFrom(stage);
    }
  }
  for (const who of [a, b]) await who.client.passCheck("check-1", ["both"], 5000, "round-0");
  for (const who of [a, b]) {
    await who.client.waitForStage("round-0", 5000);
    await vi.waitFor(() => expect(who.client.flow.view.kind).toBe("activity"));
  }
  const seated = async (who: typeof a) => ({
    ...who,
    seatId: (await person(who.id)).seatId ?? "",
  });
  return { study: l.study, worldId: world.id, a: await seated(a), b: await seated(b) };
}

/** Puts both seats straight on a stage, the way the server puts a seat on any stage. */
async function putBoth(pair: Pair, key: string) {
  for (const who of [pair.a, pair.b]) {
    await inWorld(t.db, who.seatId, async (tx, place) => {
      const stage = place.study.flow.find((candidate) => candidate.key === key);
      if (!stage) throw new Error(`expected the stage ${key}`);
      await putOn(tx, place, stage);
    });
  }
  for (const who of [pair.a, pair.b]) await who.client.waitForStage(key, 5000);
}

/** Makes it look as if someone has been away for this long. They must already be away. */
async function awayFor(id: string, seconds: number) {
  await vi.waitFor(async () => expect((await person(id)).awaySince).toBeInstanceOf(Date), {
    timeout: 5000,
  });
  await t.db
    .update(participants)
    .set({ awaySince: sql`clock_timestamp() - ${`${seconds} seconds`}::interval` })
    .where(and(eq(participants.externalId, id), isNotNull(participants.awaySince)));
}

/** Closes b's page and lets the grace period run out, so b is dropped and a is sent on. */
async function dropB(pair: Pair) {
  pair.b.client.close();
  await awayFor(pair.b.id, GRACE + 1);
  await pair.a.client.waitForStage("end-survey", 5000);
  expect((await person(pair.b.id)).ending).toBe("dropped");
}

const replacementsOf = (launchId: string) =>
  t.db.select().from(replacements).where(eq(replacements.launchId, launchId));

const eventsOf = (type: "world.incomplete" | "world.replaced") =>
  t.db.select().from(events).where(eq(events.type, type)).orderBy(events.id);

const settle = () => new Promise((resolve) => setTimeout(resolve, 700));

test("a world whose seat drops in round 2 is replaced in its cell, outside the list", async () => {
  const l = await launched({ first: "b-1" });
  const pair = await inPractice(l);
  const [first] = await t.db.select().from(worlds).where(eq(worlds.id, pair.worldId));
  expect(first).toMatchObject({ cellKey: "b-1", position: 0, replacesWorldId: null });
  await putBoth(pair, "round-2");
  await dropB(pair);

  const [waiting, ...more] = await replacementsOf(l.launchId);
  expect(more).toEqual([]);
  expect(waiting).toMatchObject({
    replacedWorldId: pair.worldId,
    cellKey: "b-1",
    cell: { cell: "b-1" },
    takenByWorldId: null,
    takenAt: null,
  });
  const incomplete = (await eventsOf("world.incomplete")).filter(
    (event) => event.worldId === pair.worldId,
  );
  expect(incomplete.map((event) => event.payload)).toEqual([
    { worldId: pair.worldId, because: "dropped" },
  ]);

  // The next pair takes the replaced place: the same cell, and no place in the list.
  const second = await matched(l);
  expect(second.world).toMatchObject({
    cellKey: "b-1",
    cell: { cell: "b-1" },
    position: null,
    replacesWorldId: pair.worldId,
  });
  const [taken] = await replacementsOf(l.launchId);
  expect(taken?.takenByWorldId).toBe(second.world.id);
  expect(taken?.takenAt).toBeInstanceOf(Date);
  const replaced = (await eventsOf("world.replaced")).filter(
    (event) => event.worldId === second.world.id,
  );
  expect(replaced.map((event) => event.payload)).toEqual([
    { replacedWorldId: pair.worldId, byWorldId: second.world.id, cell: { cell: "b-1" } },
  ]);

  // The pair after that takes the list's next place, as if nothing had been replaced.
  const third = await matched(l);
  expect(third.world).toMatchObject({
    cellKey: cellAt(l.study, l.seed, 1).key,
    position: 1,
    replacesWorldId: null,
  });
  const [launch] = await t.db.select().from(launches).where(eq(launches.id, l.launchId));
  expect(launch?.nextPosition).toBe(2);

  // The monitor says which world was replaced, and which world replaced it.
  if (!launch) throw new Error("expected the launch");
  const now = await monitor(t.db, launch, "map-task");
  const shown = new Map(now.worlds.map((world) => [world.id, world]));
  expect(shown.get(pair.worldId)).toMatchObject({ replaced: true, replaces: null });
  expect(shown.get(second.world.id)).toMatchObject({ replaced: false, replaces: 0 });
  expect(shown.get(third.world.id)).toMatchObject({ replaced: false, replaces: null });
});

test("a dropout during practice makes the world incomplete, and the one who stayed goes to the end survey", async () => {
  const l = await launched({ first: "a-1" });
  const pair = await inPractice(l);
  await dropB(pair);
  const flow = pair.a.client.flow;
  expect(flow.view.kind).toBe("questions");
  expect(await replacementsOf(l.launchId)).toEqual([
    expect.objectContaining({ replacedWorldId: pair.worldId, cellKey: "a-1" }),
  ]);
  const incomplete = (await eventsOf("world.incomplete")).filter(
    (event) => event.worldId === pair.worldId,
  );
  expect(incomplete.map((event) => event.payload)).toEqual([
    { worldId: pair.worldId, because: "dropped" },
  ]);
});

test("a report in round 1 moves both past their required stages: the world is replaced once", async () => {
  const l = await launched({ first: "a-1" });
  const pair = await inPractice(l);
  await putBoth(pair, "round-1");
  await vi.waitFor(() => expect(pair.a.client.flow.view.kind).toBe("activity"));
  pair.a.client.sendRaw({ type: "report", clientId: randomUUID(), text: "Rude." });
  for (const who of [pair.a, pair.b]) await who.client.waitForStage("end-survey", 5000);

  expect(await replacementsOf(l.launchId)).toHaveLength(1);
  const incomplete = (await eventsOf("world.incomplete")).filter(
    (event) => event.worldId === pair.worldId,
  );
  expect(incomplete.map((event) => event.payload)).toEqual([
    { worldId: pair.worldId, because: "moved" },
  ]);
});

test("two copies matching pairs as one replacement waits: exactly one world takes it", async () => {
  const l = await launched({ first: "c-1" });
  const pair = await inPractice(l);
  await putBoth(pair, "round-2");
  await dropB(pair);
  expect(await replacementsOf(l.launchId)).toHaveLength(1);

  // Four people at once, two on each copy, so both copies match as the replacement waits.
  const people = await Promise.all([
    arrive(one, l.code),
    arrive(one, l.code),
    arrive(two, l.code),
    arrive(two, l.code),
  ]);
  for (const who of people) await who.client.waitForStage("consent", 5000);
  for (const who of people) who.client.continueFrom("consent");
  for (const who of people) await who.client.waitForStage("partner", 5000);

  const made = await t.db
    .select()
    .from(worlds)
    .where(and(eq(worlds.launchId, l.launchId), ne(worlds.id, pair.worldId)));
  expect(made).toHaveLength(2);
  const replacing = made.filter((world) => world.replacesWorldId === pair.worldId);
  expect(replacing).toHaveLength(1);
  expect(replacing[0]).toMatchObject({ cellKey: "c-1", position: null });
  const other = made.find((world) => world.replacesWorldId === null);
  expect(other).toMatchObject({ position: 1, cellKey: cellAt(l.study, l.seed, 1).key });
  const [taken, ...more] = await replacementsOf(l.launchId);
  expect(more).toEqual([]);
  expect(taken?.takenByWorldId).toBe(replacing[0]?.id);
});

test("a complete world whose seat leaves during the debrief isn't replaced", async () => {
  const l = await launched({ first: "a-1" });
  const pair = await inPractice(l);
  for (const stage of ["judge-1", "judge-4"]) {
    await putBoth(pair, stage);
    for (const who of [pair.a, pair.b]) who.client.answer(stage, { clear: 5 });
    await vi.waitFor(async () =>
      expect(
        await t.db.$count(
          answers,
          and(eq(answers.stageKey, stage), inArray(answers.seatId, [pair.a.seatId, pair.b.seatId])),
        ),
      ).toBe(2),
    );
  }
  await putBoth(pair, "debrief");
  pair.a.client.sendRaw({ type: "leave" });
  await vi.waitFor(async () => expect((await person(pair.a.id)).ending).toBe("left"));
  await settle();

  expect(await replacementsOf(l.launchId)).toEqual([]);
  const incomplete = (await eventsOf("world.incomplete")).filter(
    (event) => event.worldId === pair.worldId,
  );
  expect(incomplete).toEqual([]);
});

test("a world whose seat leaves during the debrief, without having answered, is replaced", async () => {
  const l = await launched({ first: "a-1" });
  const pair = await inPractice(l);
  await putBoth(pair, "debrief");
  pair.a.client.sendRaw({ type: "leave" });
  await vi.waitFor(async () => expect((await person(pair.a.id)).ending).toBe("left"));

  expect(await replacementsOf(l.launchId)).toHaveLength(1);
  const incomplete = (await eventsOf("world.incomplete")).filter(
    (event) => event.worldId === pair.worldId,
  );
  expect(incomplete.map((event) => event.payload)).toEqual([
    { worldId: pair.worldId, because: "left" },
  ]);
});

test("a study without replace never replaces a world", async () => {
  const l = await launched({ first: "b-1", noReplace: true });
  const pair = await inPractice(l);
  await putBoth(pair, "round-2");
  await dropB(pair);
  await settle();
  expect(await replacementsOf(l.launchId)).toEqual([]);
  expect(
    (await eventsOf("world.incomplete")).filter((event) => event.worldId === pair.worldId),
  ).toEqual([]);

  const next = await matched(l);
  expect(next.world).toMatchObject({ position: 1, replacesWorldId: null });
});
