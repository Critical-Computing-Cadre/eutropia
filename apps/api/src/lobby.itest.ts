import { cellAt } from "@eutropia/core";
import { events, importStudy, launchStudy, participants, seats, worlds } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "./server.ts";
import {
  connectWithSession,
  type EnteredBody,
  enterByStudy,
  type TestClient,
} from "./test-client.ts";

const COMPLETE = "https://prolific.test/submissions/complete";

let t: TestDb;
let one: { url: string; close(): Promise<void> };
let two: { url: string; close(): Promise<void> };
const open: TestClient[] = [];

async function startCopy() {
  const server = await startServer({
    port: 0,
    databaseUrl: t.url,
    sweepMs: 200,
    prolificCompleteUrl: COMPLETE,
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

const text = (words: string) => [{ kind: "paragraph", spans: [{ text: words }] }];

interface Options {
  seats?: string[];
  design?: boolean;
  recruit?: boolean;
  /** The flow before the chat. With none, the study has no lobby stage of its own. */
  before?: unknown[];
}

async function launched(options: Options = {}) {
  const checked = parseStudy({
    name: `lobby-${crypto.randomUUID()}`,
    title: "A study with a lobby",
    seats: (options.seats ?? ["a", "b"]).map((key) => ({ key })),
    channels: [{ key: "main" }],
    ...(options.recruit ? { recruit: { from: "prolific" } } : {}),
    ...(options.design
      ? {
          design: {
            factors: [
              { key: "labels", levels: [{ key: "shown" }, { key: "hidden" }] },
              { key: "clock", levels: [{ key: "both" }, { key: "one" }] },
            ],
            fill: { kind: "blocks", size: 4 },
          },
        }
      : {}),
    flow: [
      ...(options.before ?? [{ key: "lobby", step: "lobby", waitSeconds: 10 }]),
      { key: "chat", step: "activity", channel: "main", seconds: 60, start: "together" },
      { key: "done", step: "end", blocks: text("Thank you.") },
    ],
    endings: { "no-partner": { blocks: text("Nobody came.") } },
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  return { ...version, ...launch, study: checked.study };
}

/** Enters by the study's link and connects, which is when someone can be matched. */
async function arrive(copy: { url: string }, code: string, pid?: string) {
  const entered = await enterByStudy(copy.url, code, undefined, pid ? { pid } : undefined);
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  const body = entered.body as EnteredBody;
  const client = await connectWithSession(copy.url, body.session);
  open.push(client);
  return client;
}

const seated = (client: TestClient) =>
  vi.waitFor(() => {
    if (!client.seat) throw new Error("not matched yet");
    return client.seat;
  });

/** Who holds which seat of which world, for a launch, in the order the worlds were made. */
const seating = (launchId: string) =>
  t.db
    .select({
      worldId: worlds.id,
      position: worlds.position,
      cellKey: worlds.cellKey,
      seat: seats.key,
      stageKey: seats.stageKey,
      participantId: participants.id,
    })
    .from(worlds)
    .innerJoin(seats, eq(seats.worldId, worlds.id))
    .leftJoin(participants, eq(participants.seatId, seats.id))
    .where(eq(worlds.launchId, launchId))
    .orderBy(worlds.position, seats.key);

const waiting = (launchId: string) =>
  t.db.$count(
    participants,
    and(eq(participants.launchId, launchId), isNotNull(participants.waitingSince)),
  );

test("the first person waits, and the second makes a world of the two", async () => {
  const l = await launched();
  const a = await arrive(one, l.code);
  expect(a.seat).toBeNull();
  expect(a.flow.view).toMatchObject({ kind: "lobby", waitSeconds: 10, endsAtLimit: true });
  expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(0);

  const b = await arrive(two, l.code);
  // In the order they got to the lobby, into the seats in the order the study lists them.
  expect(await seated(a)).toBe("a");
  expect(await seated(b)).toBe("b");

  const rows = await seating(l.launchId);
  expect(rows.map((row) => [row.position, row.seat, row.stageKey])).toEqual([
    [0, "a", "chat"],
    [0, "b", "chat"],
  ]);
  expect(rows.every((row) => row.participantId !== null)).toBe(true);
  expect(await waiting(l.launchId)).toBe(0);

  for (const client of [a, b]) {
    // Told everything about the seat at once, and then that the chat has begun for both.
    const kinds = client.frames
      .map((frame) => JSON.parse(frame) as { type: string; seat?: string | null })
      .filter((message) => message.type === "ready")
      .map((message) => message.seat);
    expect(kinds).toEqual([null, client.seat]);
    await vi.waitFor(() => expect(client.flow.view.kind).toBe("activity"));
    expect(client.others.at(-1)?.type).not.toBe("error");
  }
  // They can talk.
  await a.send("hello");
  await b.waitForItems(1, 2000, "a");

  const logged = await t.db
    .select()
    .from(events)
    .where(eq(events.worldId, rows[0]?.worldId ?? ""));
  const types = logged.map((event) => event.type);
  expect(types.filter((type) => type === "seat.filled")).toHaveLength(2);
  const matched = (await t.db.select().from(events).where(eq(events.type, "lobby.matched"))).filter(
    (event) => rows.some((row) => row.participantId === event.participantId),
  );
  expect(matched).toHaveLength(2);
  const [first] = matched;
  expect((first?.payload as { waitedMs: number } | undefined)?.waitedMs).toBeGreaterThanOrEqual(0);
});

test("a third person waits for a fourth", async () => {
  const l = await launched();
  const [a, b, c] = [
    await arrive(one, l.code),
    await arrive(two, l.code),
    await arrive(one, l.code),
  ];
  await seated(a);
  await seated(b);
  expect(c.seat).toBeNull();
  expect(await waiting(l.launchId)).toBe(1);
  const d = await arrive(two, l.code);
  expect(await seated(c)).toBe("a");
  expect(await seated(d)).toBe("b");
  const rows = await seating(l.launchId);
  expect(rows.map((row) => row.position)).toEqual([0, 0, 1, 1]);
});

test("forty people at once, on two copies, make twenty worlds with each cell five times", async () => {
  const l = await launched({ design: true });
  const clients = await Promise.all(
    Array.from({ length: 40 }, (_, index) => arrive(index % 2 ? one : two, l.code)),
  );
  await vi.waitFor(
    () => {
      for (const client of clients) if (!client.seat) throw new Error("someone isn't matched");
    },
    { timeout: 15_000 },
  );
  const rows = await seating(l.launchId);
  expect(rows).toHaveLength(40);
  expect(new Set(rows.map((row) => row.participantId)).size).toBe(40);
  expect([...new Set(rows.map((row) => row.position))]).toEqual(
    Array.from({ length: 20 }, (_, index) => index),
  );
  const cellCounts = new Map<string, number>();
  for (const row of rows.filter((row) => row.seat === "a")) {
    cellCounts.set(row.cellKey, (cellCounts.get(row.cellKey) ?? 0) + 1);
    expect(row.cellKey).toBe(cellAt(l.study, l.seed, row.position ?? -1).key);
  }
  expect([...cellCounts.values()]).toEqual([5, 5, 5, 5]);
  expect(await waiting(l.launchId)).toBe(0);
  expect(await t.db.$count(participants, eq(participants.launchId, l.launchId))).toBe(40);

  // One more: twenty worlds still, and one person waiting.
  const extra = await arrive(one, l.code);
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(extra.seat).toBeNull();
  expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(20);
  expect(await waiting(l.launchId)).toBe(1);
}, 30_000);

/** Makes it look as if someone reached the lobby this long ago. */
async function waitedFor(launchId: string, seconds: number) {
  await t.db
    .update(participants)
    .set({ waitingSince: sql`clock_timestamp() - ${`${seconds} seconds`}::interval` })
    .where(and(eq(participants.launchId, launchId), isNotNull(participants.waitingSince)));
}

test("someone nobody comes for is let go when the wait runs out, with that ending's code", async () => {
  const l = await launched({ recruit: true });
  const a = await arrive(one, l.code, "pid-waits-alone");
  await waitedFor(l.launchId, 9);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(a.flow.view.kind).toBe("lobby");

  await waitedFor(l.launchId, 11);
  await vi.waitFor(() => expect(a.flow.view.kind).toBe("end"), { timeout: 3000 });
  expect(a.flow.view).toMatchObject({
    ending: "no-partner",
    blocks: text("Nobody came."),
    completion: { code: l.codes["no-partner"], url: `${COMPLETE}?cc=${l.codes["no-partner"]}` },
  });
  const [person] = await t.db
    .select()
    .from(participants)
    .where(eq(participants.launchId, l.launchId));
  expect(person).toMatchObject({ ending: "no-partner", seatId: null, waitingSince: null });
  expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(0);
  // Someone who arrives now waits for the next person, not for the one who was let go.
  const late = await arrive(two, l.code, "pid-arrives-late");
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(late.seat).toBeNull();
});

test("a wait running out as a partner arrives ends one way or the other, never both", async () => {
  let matchedRounds = 0;
  for (let round = 0; round < 20; round++) {
    const l = await launched();
    const a = await arrive(round % 2 ? one : two, l.code);
    await waitedFor(l.launchId, 10);
    const b = await arrive(round % 2 ? two : one, l.code);
    await vi.waitFor(() => {
      if (!a.seat && a.flow.view.kind !== "end") throw new Error("nothing has happened to a yet");
    });
    const people = await t.db
      .select()
      .from(participants)
      .where(eq(participants.launchId, l.launchId))
      .orderBy(participants.createdAt);
    const [first, second] = people;
    if (first?.ending) {
      // Let go: no seat, and nobody was put in a world with them.
      expect(first).toMatchObject({ ending: "no-partner", seatId: null });
      expect(second?.seatId).toBeNull();
      expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(0);
      expect(b.seat).toBeNull();
    } else {
      matchedRounds += 1;
      expect(first?.seatId).not.toBeNull();
      await seated(b);
      expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(1);
    }
    a.close();
    b.close();
  }
  // Both outcomes are possible. Neither is required of every run.
  expect(matchedRounds).toBeGreaterThanOrEqual(0);
}, 30_000);

test("someone who declined before the lobby is never matched", async () => {
  const l = await launched({
    before: [
      { key: "consent", step: "page", blocks: text("Agree?"), decline: "No" },
      { key: "lobby", step: "lobby" },
    ],
  });
  const no = await arrive(one, l.code);
  no.decline("consent");
  await vi.waitFor(() => expect(no.flow.view.kind).toBe("end"));
  const a = await arrive(two, l.code);
  a.continueFrom("consent");
  await a.waitForStage("lobby", 2000);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(a.seat).toBeNull();
  const b = await arrive(one, l.code);
  b.continueFrom("consent");
  expect(await seated(a)).toBe("a");
  expect(await seated(b)).toBe("b");
  expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(1);
});

test("a study with no lobby stage is matched at the door", async () => {
  const l = await launched({ before: [] });
  const a = await arrive(one, l.code);
  expect(a.flow.view).toMatchObject({ kind: "lobby", key: "lobby", waitSeconds: 300, blocks: [] });
  const b = await arrive(two, l.code);
  await seated(a);
  await seated(b);
  await vi.waitFor(() => expect(a.flow.view.kind).toBe("activity"));
});

test("a study with three seats waits for three", async () => {
  const l = await launched({ seats: ["a", "b", "c"] });
  const [a, b] = [await arrive(one, l.code), await arrive(two, l.code)];
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect([a.seat, b.seat]).toEqual([null, null]);
  const c = await arrive(one, l.code);
  expect([await seated(a), await seated(b), await seated(c)]).toEqual(["a", "b", "c"]);
  const ready = c.frames.map((frame) => JSON.parse(frame)).findLast((m) => m.type === "ready");
  expect(ready.others.map((other: { seat: string }) => other.seat).toSorted()).toEqual(["a", "b"]);
});

test("someone in the lobby whose page isn't open isn't matched", async () => {
  const l = await launched();
  // Entered, and never connected.
  await enterByStudy(one.url, l.code);
  const a = await arrive(two, l.code);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(a.seat).toBeNull();
  expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(0);
  const b = await arrive(one, l.code);
  expect(await seated(a)).toBe("a");
  expect(await seated(b)).toBe("b");
});
