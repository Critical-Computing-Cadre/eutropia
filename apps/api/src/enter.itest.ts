import path from "node:path";
import { cellAt, cells } from "@eutropia/core";
import {
  createWorld,
  deliveries,
  events,
  importStudy,
  launches,
  launchStudy,
  participants,
  seats,
  stopLaunch,
  worlds,
} from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy } from "@eutropia/study-files";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "./server.ts";
import {
  connectWithSession,
  type EnteredBody,
  enterByStudy,
  type TestClient,
} from "./test-client.ts";

const examples = path.resolve(import.meta.dirname, "../../../studies/examples");

let t: TestDb;
let one: { url: string; close(): Promise<void> };
let two: { url: string; close(): Promise<void> };
const open: TestClient[] = [];

async function startCopy() {
  const server = await startServer({ port: 0, databaseUrl: t.url, sweepMs: 200 });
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

/** The day-out example, with its four cells in blocks of four, imported and launched. */
async function launched() {
  const loaded = await loadStudy(path.join(examples, "day-out"));
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const study = { ...loaded.study, name: `day-out-${crypto.randomUUID()}` };
  const version = await importStudy(t.db, study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  return { ...version, ...launch, study };
}

/** Enters, and fails the test if the study didn't let them in. */
async function enterIn(copy: { url: string }, code: string, session?: string) {
  const entered = await enterByStudy(copy.url, code, session);
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  return entered.body as EnteredBody;
}

async function join(copy: { url: string }, session: string): Promise<TestClient> {
  const client = await connectWithSession(copy.url, session);
  open.push(client);
  return client;
}

/** Who holds which seat of which world, for a launch, in the order the worlds were made. */
async function seating(launchId: string) {
  return t.db
    .select({
      worldId: worlds.id,
      position: worlds.position,
      cellKey: worlds.cellKey,
      seatId: seats.id,
      seat: seats.key,
      participantId: participants.id,
    })
    .from(worlds)
    .innerJoin(seats, eq(seats.worldId, worlds.id))
    .leftJoin(participants, eq(participants.seatId, seats.id))
    .where(eq(worlds.launchId, launchId))
    .orderBy(worlds.position, seats.key);
}

test("the first two people get the two seats of one world, and the third starts another", async () => {
  const l = await launched();
  const first = await enterIn(one, l.code);
  const second = await enterIn(two, l.code);
  const third = await enterIn(one, l.code);
  expect([first.seat, second.seat, third.seat]).toEqual(["a", "b", "a"]);
  expect(first).toMatchObject({ resumed: false, study: l.code, title: "Plan a day out" });
  expect(new Set([first.session, second.session, third.session]).size).toBe(3);

  const seated = await seating(l.launchId);
  expect(seated.map((row) => [row.position, row.seat, row.participantId !== null])).toEqual([
    [0, "a", true],
    [0, "b", true],
    [1, "a", true],
    [1, "b", false],
  ]);
  const [launch] = await t.db.select().from(launches).where(eq(launches.id, l.launchId));
  expect(launch?.nextPosition).toBe(2);
});

test("entering is logged for the seat, with no secret in the log", async () => {
  const l = await launched();
  const first = await enterIn(one, l.code);
  const [seat] = await seating(l.launchId);
  const logged = await t.db
    .select()
    .from(events)
    .where(eq(events.seatId, seat?.seatId ?? ""));
  expect(logged.map((event) => event.type).toSorted()).toEqual(["seat.filled", "session.started"]);
  expect(JSON.stringify(logged)).not.toContain(first.session);
});

test("forty people at once, on two copies, fill twenty worlds with nobody sharing a seat", async () => {
  const l = await launched();
  const all = await Promise.all(
    Array.from({ length: 40 }, (_, i) => enterIn(i % 2 === 0 ? one : two, l.code)),
  );
  expect(new Set(all.map((entered) => entered.session)).size).toBe(40);

  const seated = await seating(l.launchId);
  // Twenty worlds, at positions 0 to 19, each used once.
  expect([...new Set(seated.map((row) => row.position))]).toEqual(
    Array.from({ length: 20 }, (_, i) => i),
  );
  // Forty seats, every one held, by forty different people.
  expect(seated).toHaveLength(40);
  expect(seated.every((row) => row.participantId !== null)).toBe(true);
  expect(new Set(seated.map((row) => row.participantId)).size).toBe(40);
  expect(await t.db.$count(participants, eq(participants.launchId, l.launchId))).toBe(40);

  // In blocks of four, twenty worlds hold each of the four cells five times.
  const byCell = new Map<string, number>();
  for (const row of seated.filter((row) => row.seat === "a")) {
    byCell.set(row.cellKey, (byCell.get(row.cellKey) ?? 0) + 1);
  }
  expect(Object.fromEntries(byCell)).toEqual({
    "shown.both": 5,
    "shown.one": 5,
    "hidden.both": 5,
    "hidden.one": 5,
  });
});

test("a world's cell can be worked out again from the launch's seed and the world's position", async () => {
  const l = await launched();
  for (let i = 0; i < 8; i++) await enterIn(one, l.code);
  const made = await t.db.select().from(worlds).where(eq(worlds.launchId, l.launchId));
  expect(made).toHaveLength(4);
  for (const world of made) {
    const expected = cellAt(l.study, l.seed, world.position ?? -1);
    expect(world.cellKey).toBe(expected.key);
    expect(world.cell).toEqual(expected.levels);
  }
});

/** Enters pairs until one lands in the wanted cell, and returns that pair's sessions. */
async function pairIn(code: string, launchId: string, cellKey: string) {
  for (let tries = 0; tries < 8; tries++) {
    const a = await enterIn(one, code);
    const b = await enterIn(two, code);
    const seated = await seating(launchId);
    if (seated.at(-1)?.cellKey === cellKey) return { a, b, worldId: seated.at(-1)?.worldId ?? "" };
  }
  throw new Error(`No world in ${cellKey} after eight pairs.`);
}

/** Waits until the chat has begun for a seat: the first to arrive waits for the other. */
const started = (client: TestClient) =>
  vi.waitFor(() => expect(client.flow.view).toMatchObject({ key: "chat", kind: "activity" }), {
    timeout: 3000,
  });

test("a world's seats get their features from its cell", async () => {
  const l = await launched();
  const pair = await pairIn(l.code, l.launchId, "hidden.one");
  const a = await join(one, pair.a.session);
  const b = await join(two, pair.b.session);

  // The level `one` turns the timer off for seat b, and nobody else.
  expect(a.features.timer).toBe(true);
  expect(b.features.timer).toBe(false);
  // The level `hidden` turns message labels off for everyone.
  expect(a.features.messageLabels).toBe(false);
  expect(b.features.messageLabels).toBe(false);

  for (const client of [a, b]) {
    await client.waitForStage("welcome", 2000);
    client.continueFrom("welcome");
    await client.waitForStage("before", 2000);
    client.answer("before", { often: 3, weather: "in" });
  }
  await started(a);
  await started(b);
  expect(a.flow.view).toMatchObject({ kind: "activity", endsAt: expect.any(String) });
  // Seat b is never sent the end time, in what the server actually sends.
  expect(b.flow.view).toMatchObject({ kind: "activity", endsAt: null });
  expect(JSON.stringify(b.others)).not.toContain('endsAt":"');

  await a.send("hello");
  const [shown] = await b.waitForItems(1, 2000);
  expect(shown?.delivery.label).toBeNull();
  const stored = await t.db
    .select({ label: deliveries.label })
    .from(deliveries)
    .innerJoin(seats, eq(seats.id, deliveries.toSeatId))
    .where(eq(seats.worldId, pair.worldId));
  expect(stored.map((row) => row.label)).toEqual([null, null]);
});

test("in a cell that shows labels, the channel's label is on the message", async () => {
  const l = await launched();
  const pair = await pairIn(l.code, l.launchId, "shown.both");
  const a = await join(one, pair.a.session);
  const b = await join(two, pair.b.session);
  expect(b.features).toMatchObject({ timer: true, messageLabels: true });
  for (const client of [a, b]) {
    await client.waitForStage("welcome", 2000);
    client.continueFrom("welcome");
    await client.waitForStage("before", 2000);
    client.answer("before", { often: 3, weather: "in" });
  }
  await started(a);
  await started(b);
  expect(b.flow.view).toMatchObject({ kind: "activity", endsAt: expect.any(String) });
  await a.send("hello");
  expect((await b.waitForItems(1, 2000))[0]?.delivery.label).toBe("Sent from the chat");
});

test("coming back with the session gives the same seat, and makes nobody new", async () => {
  const l = await launched();
  const first = await enterIn(one, l.code);
  const before = await t.db.$count(participants, eq(participants.launchId, l.launchId));

  const back = await enterIn(two, l.code, first.session);
  expect(back).toMatchObject({ session: first.session, seat: "a", resumed: true });
  expect(await t.db.$count(participants, eq(participants.launchId, l.launchId))).toBe(before);

  // And the session still opens the same seat's socket.
  const client = await join(one, back.session);
  expect(client.seat).toBe("a");
});

test("a session from another launch is ignored, and a new seat is given", async () => {
  const mine = await launched();
  const theirs = await launched();
  const elsewhere = await enterIn(one, theirs.code);

  const here = await enterIn(one, mine.code, elsewhere.session);
  expect(here.resumed).toBe(false);
  expect(here.session).not.toBe(elsewhere.session);
  expect(await t.db.$count(participants, eq(participants.launchId, mine.launchId))).toBe(1);
  // A session that was never given out is ignored the same way.
  expect((await enterIn(one, mine.code, "made-up")).resumed).toBe(false);
});

test("after a stop, new people are told it's closed, and someone already in still gets in", async () => {
  const l = await launched();
  const first = await enterIn(one, l.code);
  await stopLaunch(t.db, l.studyId, "a test");

  const late = await enterByStudy(two, l.code);
  expect(late.status).toBe(410);
  expect(late.body).toEqual({ error: "closed" });
  expect(await t.db.$count(participants, eq(participants.launchId, l.launchId))).toBe(1);

  const back = await enterIn(two, l.code, first.session);
  expect(back).toMatchObject({ session: first.session, resumed: true });
});

test("a code that isn't a study's gets 404, and a request with neither link nor study gets 400", async () => {
  expect((await enterByStudy(one.url, "nosuchcode12")).status).toBe(404);
  const neither = await fetch(`${one.url}/enter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  expect(neither.status).toBe(400);
  const both = await fetch(`${one.url}/enter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ link: "x", study: "y" }),
  });
  expect(both.status).toBe(400);
});

test("a seat's own link still works, each use a new person, in the world's cell", async () => {
  const l = await launched();
  const cell = cells(l.study).find((known) => known.key === "hidden.one");
  if (!cell) throw new Error("expected the cell");
  const world = await createWorld(t.db, l.versionId, { cell });
  const link = world.seats.find((seat) => seat.key === "b")?.token ?? "";

  const enter = () =>
    fetch(`${one.url}/enter`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ link }),
    }).then((response) => response.json() as Promise<{ session: string; seat: string }>);
  const first = await enter();
  const second = await enter();
  expect(first.seat).toBe("b");
  expect(second.session).not.toBe(first.session);

  const seatId = world.seats.find((seat) => seat.key === "b")?.seatId ?? "";
  const holders = await t.db.select().from(participants).where(eq(participants.seatId, seatId));
  expect(holders).toHaveLength(2);
  expect(holders.every((holder) => holder.launchId === null)).toBe(true);

  const client = await join(one, first.session);
  expect(client.features).toMatchObject({ timer: false, messageLabels: false });
});

test("the database itself refuses two people from a launch in one seat", async () => {
  const l = await launched();
  await enterIn(one, l.code);
  const [seat] = await seating(l.launchId);
  await expect(
    t.db.insert(participants).values({ launchId: l.launchId, seatId: seat?.seatId ?? "" }),
  ).rejects.toThrow();
});

test("a burst of arrivals on one copy never has any of them waiting in the database for a lock", async () => {
  // Each arrival that waits for the launch's lock holds one of the copy's few database
  // connections while it waits. Ten waiting at once would leave none for messages.
  const l = await launched();
  let most = 0;
  let sampling = true;
  const watch = (async () => {
    while (sampling) {
      const [row] = await t.db.execute<{ waiting: number }>(sql`
        select count(*)::int as waiting from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`);
      most = Math.max(most, row?.waiting ?? 0);
    }
  })();
  const all = await Promise.all(Array.from({ length: 80 }, () => enterIn(one, l.code)));
  sampling = false;
  await watch;

  expect(new Set(all.map((entered) => entered.session)).size).toBe(80);
  expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(40);
  expect(most).toBe(0);
});
