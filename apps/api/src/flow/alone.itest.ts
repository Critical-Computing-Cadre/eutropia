import {
  answers,
  createWorld,
  type Database,
  events,
  importStudy,
  launchStudy,
  participants,
  worlds,
} from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "../server.ts";
import {
  connect,
  connectWithSession,
  type EnteredBody,
  enterByStudy,
  type TestClient,
} from "../test-client.ts";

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

const text = (words: string) => [{ kind: "paragraph", spans: [{ text: words }] }];

/** Consent and a question alone, then the lobby, a chat, and the end. */
async function launched(recruit = false) {
  const checked = parseStudy({
    name: `alone-${crypto.randomUUID()}`,
    title: "A study with stages before the lobby",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    ...(recruit ? { recruit: { from: "prolific" } } : {}),
    flow: [
      { key: "consent", step: "page", blocks: text("Do you agree?"), decline: "I don't agree" },
      {
        key: "before",
        step: "questions",
        title: "Before",
        questions: [{ key: "mood", kind: "text", text: "How are you?" }],
      },
      { key: "lobby", step: "lobby" },
      { key: "chat", step: "activity", channel: "main", seconds: 60, start: "together" },
      { key: "done", step: "end", blocks: text("Thank you.") },
    ],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  return { ...version, ...launch };
}

async function arrive(copy: { url: string }, code: string, pid?: string) {
  const entered = await enterByStudy(copy.url, code, undefined, pid ? { pid } : undefined);
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  const body = entered.body as EnteredBody;
  const client = await connectWithSession(copy.url, body.session);
  open.push(client);
  return { client, body };
}

const people = (db: Database, launchId: string) =>
  db.select().from(participants).where(eq(participants.launchId, launchId));

test("someone who enters has no seat and no world, and is on the first stage", async () => {
  const l = await launched();
  const { client, body } = await arrive(one, l.code);
  expect(body.seat).toBeNull();
  expect(client.seat).toBeNull();
  expect(client.flow.view).toMatchObject({ kind: "page", key: "consent", step: 1, of: 4 });
  const [person] = await people(t.db, l.launchId);
  expect(person).toMatchObject({ seatId: null, stageKey: "consent", ending: null });
  expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(0);

  const entered = (await t.db.select().from(events).where(eq(events.type, "stage.entered"))).filter(
    (event) => event.participantId === person?.id,
  );
  expect(entered).toHaveLength(1);
  expect(entered[0]).toMatchObject({ seatId: null, worldId: null, payload: { stage: "consent" } });
});

test("a page and questions are done alone, and the answers are kept against the person", async () => {
  const l = await launched();
  const { client } = await arrive(one, l.code);
  client.continueFrom("consent");
  await client.waitForStage("before", 2000);
  expect(client.flow.view).toMatchObject({ kind: "questions", step: 2 });

  client.answer("before", {});
  await client.waitForOther((message) => message.type === "error", 2000);
  expect(client.flow.view.key).toBe("before");

  client.answer("before", { mood: "fine" });
  const lobby = await client.waitForStage("lobby", 2000);
  expect(lobby.view).toMatchObject({ kind: "lobby", waitSeconds: 300 });
  if (lobby.view.kind !== "lobby") throw new Error("expected the lobby");
  expect(Date.parse(lobby.view.since)).toBeLessThanOrEqual(Date.parse(lobby.now));

  const [person] = await people(t.db, l.launchId);
  expect(person?.stageKey).toBe("lobby");
  expect(person?.waitingSince).toBeInstanceOf(Date);
  const given = await t.db
    .select()
    .from(answers)
    .where(eq(answers.participantId, person?.id ?? ""));
  expect(given).toMatchObject([
    { seatId: null, stageKey: "before", questionKey: "mood", value: "fine" },
  ]);
  // Still nobody to be with, so still no world.
  expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(0);
});

test("a second press, or a press for a stage they've left, changes nothing", async () => {
  const l = await launched();
  const { client } = await arrive(one, l.code);
  client.continueFrom("consent");
  client.continueFrom("consent");
  await client.waitForStage("before", 2000);
  client.continueFrom("consent");
  client.continueFrom("before");
  client.sendRaw({ type: "send", channel: "main", clientId: "too-soon", text: "anyone?" });
  await client.waitForOther((message) => message.type === "error", 2000);
  expect(client.flow.view.key).toBe("before");
  expect(client.others.filter((message) => message.type === "error")).toMatchObject([
    { code: "not-sent", clientId: "too-soon" },
  ]);
});

test("a reload, and another browser with the same id, are on the same stage", async () => {
  const l = await launched(true);
  const first = await arrive(one, l.code, "pid-alone-1");
  first.client.continueFrom("consent");
  await first.client.waitForStage("before", 2000);

  const reloaded = await connectWithSession(two.url, first.body.session);
  open.push(reloaded);
  expect(reloaded.flow.view.key).toBe("before");
  const elsewhere = await arrive(two, l.code, "pid-alone-1");
  expect(elsewhere.body).toMatchObject({ seat: null, resumed: true });
  expect(elsewhere.client.flow.view.key).toBe("before");
  expect(await people(t.db, l.launchId)).toHaveLength(1);

  // What one of them does, the others are told.
  elsewhere.client.answer("before", { mood: "fine" });
  await first.client.waitForStage("lobby", 2000);
  await reloaded.waitForStage("lobby", 2000);
});

test("declining alone ends the person, and nobody is kept waiting for them", async () => {
  const l = await launched();
  const { client } = await arrive(one, l.code);
  client.decline("consent");
  await vi.waitFor(() => expect(client.flow.view.kind).toBe("end"));
  expect(client.flow.view).toMatchObject({ ending: "declined", completion: null });
  const [person] = await people(t.db, l.launchId);
  expect(person).toMatchObject({ ending: "declined", seatId: null, waitingSince: null });
  expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(0);
  const ended = (await t.db.select().from(events).where(eq(events.type, "session.ended"))).filter(
    (event) => event.participantId === person?.id,
  );
  expect(ended).toHaveLength(1);
});

test("two people alone are told nothing of each other", async () => {
  const l = await launched();
  const a = await arrive(one, l.code);
  const b = await arrive(two, l.code);
  for (const { client } of [a, b]) {
    const ready = client.frames.map((frame) => JSON.parse(frame)).find((m) => m.type === "ready");
    expect(ready).toMatchObject({ seat: null, others: [], seq: 0 });
  }
  a.client.continueFrom("consent");
  await a.client.waitForStage("before", 2000);
  expect(b.client.flow.view.key).toBe("consent");
  expect(b.client.others.filter((message) => message.type === "presence")).toEqual([]);
});

test("a seat's testing link goes through every stage in the seat, and steps over the lobby", async () => {
  const l = await launched();
  const world = await createWorld(t.db, l.versionId);
  const [a, b] = await Promise.all(world.seats.map((seat) => connect(one.url, seat.token)));
  if (!a || !b) throw new Error("expected two seats");
  open.push(a, b);
  expect(a.seat).toBe("a");
  for (const client of [a, b]) {
    expect(client.flow.view).toMatchObject({ kind: "page", key: "consent", step: 1, of: 4 });
    client.continueFrom("consent");
    await client.waitForStage("before", 2000);
    client.answer("before", { mood: "fine" });
  }
  // Straight from the questions to the chat, which starts for both.
  await vi.waitFor(() => expect(a.flow.view.kind).toBe("activity"));
  await vi.waitFor(() => expect(b.flow.view.kind).toBe("activity"));
});
