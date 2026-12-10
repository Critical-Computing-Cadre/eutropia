import path from "node:path";
import {
  blockIds,
  events,
  importStudy,
  launchStudy,
  participants,
  seats,
  sessions,
  stopLaunch,
  worlds,
} from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { flowView } from "./flow/view.ts";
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
const said: string[] = [];
/** Every id a test used, to look for in what the server logged. */
const used = new Set<string>();

async function startCopy() {
  const server = await startServer({ port: 0, databaseUrl: t.url, sweepMs: 200 });
  return { url: `http://127.0.0.1:${server.port}`, close: server.close };
}

beforeAll(async () => {
  for (const method of ["log", "error", "warn", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
      said.push(parts.map(String).join(" "));
    });
  }
  t = await withTestDb();
  one = await startCopy();
  two = await startCopy();
});
afterAll(async () => {
  await one.close();
  await two.close();
  await t.close();
});

/** A new id nobody has used. */
function pid(): string {
  const id = `pid-${crypto.randomUUID()}`;
  used.add(id);
  return id;
}

/** The day-out example, taking its people from Prolific, imported under a name of its own. */
async function imported(recruit = true) {
  const loaded = await loadStudy(path.join(examples, "day-out"));
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const checked = parseStudy({
    ...loaded.study,
    name: `day-out-${crypto.randomUUID()}`,
    ...(recruit ? { recruit: { from: "prolific" } } : {}),
    flow: loaded.study.flow.map((stage) =>
      stage.step === "link" && recruit
        ? { ...stage, url: "https://example.org/survey?seat={seat}&who={externalId}" }
        : stage,
    ),
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const teamId = await testTeam(t.db);
  return { teamId, study: checked.study, ...(await importStudy(t.db, checked.study, teamId)) };
}

async function launch(version: { studyId: string; versionId: string }) {
  const made = await launchStudy(t.db, { ...version, by: "a test" });
  if (made.status !== "launched") throw new Error("expected a launch");
  return made;
}

async function launched(recruit = true) {
  const version = await imported(recruit);
  return { ...version, ...(await launch(version)) };
}

const from = (id: string) => ({ pid: id, study: "prolific-study", session: `sub-${id}` });

/** Enters with a Prolific id, and fails the test if the study didn't let them in. */
async function enterAs(copy: { url: string }, code: string, id: string, session?: string) {
  const entered = await enterByStudy(copy.url, code, session, from(id));
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  return entered.body as EnteredBody;
}

const people = (launchId: string) =>
  t.db.select().from(participants).where(eq(participants.launchId, launchId));

test("each id is one person, and the same id again is the same person", async () => {
  const l = await launched();
  const [ada, ben] = [pid(), pid()];
  const first = await enterAs(one, l.code, ada);
  const second = await enterAs(two, l.code, ben);
  expect([first.seat, second.seat]).toEqual([null, null]);
  expect(first.resumed).toBe(false);

  // A second browser, or one that kept nothing: no session, only the id.
  const back = await enterAs(two, l.code, ada);
  expect(back).toMatchObject({ seat: null, resumed: true, study: l.code });
  expect(back.session).not.toBe(first.session);

  const all = await people(l.launchId);
  expect(all).toHaveLength(2);
  expect(all.find((person) => person.externalId === ada)).toMatchObject({
    source: "prolific",
    externalStudyId: "prolific-study",
    externalSessionId: `sub-${ada}`,
  });
  // Both of their sessions open the same person.
  const theirs = await t.db
    .select({ participantId: sessions.participantId })
    .from(sessions)
    .innerJoin(participants, eq(participants.id, sessions.participantId))
    .where(eq(participants.externalId, ada));
  expect(theirs).toHaveLength(2);
  expect(new Set(theirs.map((row) => row.participantId)).size).toBe(1);
});

test("coming back with the session and the same id keeps the session", async () => {
  const l = await launched();
  const ada = pid();
  const first = await enterAs(one, l.code, ada);
  const back = await enterAs(two, l.code, ada, first.session);
  expect(back).toMatchObject({ session: first.session, seat: null, resumed: true });
  expect(await t.db.$count(sessions)).toBeGreaterThan(0);
  expect(await people(l.launchId)).toHaveLength(1);
});

test("one id entering twenty times at once, on two copies, is one person", async () => {
  const l = await launched();
  const ada = pid();
  const all = await Promise.all(
    Array.from({ length: 20 }, (_, index) => enterAs(index % 2 ? one : two, l.code, ada)),
  );
  expect(new Set(all.map((entered) => entered.seat))).toEqual(new Set([null]));
  expect(all.filter((entered) => !entered.resumed)).toHaveLength(1);
  expect(await people(l.launchId)).toHaveLength(1);
  expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(0);
});

test("a kept session with a different id in the address is a different person", async () => {
  const l = await launched();
  const [ada, ben] = [pid(), pid()];
  const first = await enterAs(one, l.code, ada);
  const second = await enterAs(one, l.code, ben, first.session);
  expect(second).toMatchObject({ seat: null, resumed: false });
  expect(second.session).not.toBe(first.session);
  expect(await people(l.launchId)).toHaveLength(2);
});

test("a Prolific study opened with no id, or with one that can't be an id, lets nobody in", async () => {
  const l = await launched();
  const none = await enterByStudy(one.url, l.code);
  expect(none.status).toBe(400);
  expect(none.body).toEqual({ error: "no-id", source: "prolific" });
  const long = await enterByStudy(one.url, l.code, undefined, { pid: "x".repeat(65) });
  expect(long.body).toEqual({ error: "no-id", source: "prolific" });
  const spaced = await enterByStudy(one.url, l.code, undefined, { pid: "two words" });
  expect(spaced.body).toEqual({ error: "no-id", source: "prolific" });
  expect(await people(l.launchId)).toHaveLength(0);
  expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(0);

  // A kept session doesn't stand in for the id.
  const ada = pid();
  const first = await enterAs(one, l.code, ada);
  expect((await enterByStudy(one.url, l.code, first.session)).body).toEqual({
    error: "no-id",
    source: "prolific",
  });
});

test("a blocked id and one from an earlier launch are turned away with the same words", async () => {
  const version = await imported();
  const [returning, blocked, blockedHere] = [pid(), pid(), pid()];
  const pilot = await launch(version);
  await enterAs(one, pilot.code, returning);
  await stopLaunch(t.db, version.studyId, "a test");
  const main = await launch(version);
  await blockIds(t.db, { teamId: version.teamId, source: "prolific", ids: [blocked] });
  await blockIds(t.db, {
    teamId: version.teamId,
    studyId: version.studyId,
    source: "prolific",
    ids: [blockedHere],
  });

  const answers = [];
  for (const id of [returning, blocked, blockedHere]) {
    answers.push(await enterByStudy(two.url, main.code, undefined, from(id)));
  }
  for (const answer of answers) {
    expect(answer.status).toBe(403);
    expect(answer.body).toEqual({ error: "not-eligible", source: "prolific" });
  }
  expect(await people(main.launchId)).toHaveLength(0);
  expect(await t.db.$count(worlds, eq(worlds.launchId, main.launchId))).toBe(0);

  const refused = await t.db.select().from(events).where(eq(events.type, "entry.refused"));
  const mine = refused
    .map((event) => event.payload as { launchId: string; reason: string; externalId: string })
    .filter((payload) => payload.launchId === main.launchId);
  expect(mine).toEqual([
    { launchId: main.launchId, reason: "taken-part", externalId: returning },
    { launchId: main.launchId, reason: "blocked", externalId: blocked },
    { launchId: main.launchId, reason: "blocked", externalId: blockedHere },
  ]);
});

test("someone blocked after they were let in still gets back in", async () => {
  const l = await launched();
  const ada = pid();
  await enterAs(one, l.code, ada);
  await blockIds(t.db, { teamId: l.teamId, source: "prolific", ids: [ada] });
  expect(await enterAs(two, l.code, ada)).toMatchObject({ seat: null, resumed: true });
});

test("after a stop, a known id gets back in and a new one is told it's closed", async () => {
  const l = await launched();
  const ada = pid();
  await enterAs(one, l.code, ada);
  await stopLaunch(t.db, l.studyId, "a test");
  expect(await enterAs(two, l.code, ada)).toMatchObject({ seat: null, resumed: true });
  const late = await enterByStudy(two.url, l.code, undefined, from(pid()));
  expect(late.status).toBe(410);
  expect(late.body).toEqual({ error: "closed" });
});

test("a study that doesn't recruit takes no notice of an id", async () => {
  const l = await launched(false);
  const ada = pid();
  const first = await enterAs(one, l.code, ada);
  const second = await enterAs(one, l.code, ada);
  expect([first.seat, second.seat]).toEqual([null, null]);
  const all = await people(l.launchId);
  expect(all.map((person) => person.externalId)).toEqual([null, null]);
});

test("a link's address can carry the person's id, escaped", async () => {
  const l = await launched();
  const odd = "a&b=c/d";
  used.add(odd);
  // Two people, through the stages before the lobby, so that there's a seat to look at.
  const clients: TestClient[] = [];
  for (const id of [odd, pid()]) {
    const client = await connectWithSession(one.url, (await enterAs(one, l.code, id)).session);
    clients.push(client);
    client.continueFrom("welcome");
    await client.waitForStage("before", 2000);
    client.answer("before", { often: 3, weather: "in" });
  }
  await vi.waitFor(() => expect(clients[0]?.seat).toBe("a"));
  const [seat] = await t.db
    .select({ id: seats.id, worldId: seats.worldId })
    .from(seats)
    .innerJoin(worlds, eq(worlds.id, seats.worldId))
    .where(and(eq(worlds.launchId, l.launchId), eq(seats.key, "a")));
  if (!seat) throw new Error("expected a seat");
  await t.db.update(seats).set({ stageKey: "survey" }).where(eq(seats.id, seat.id));
  const { view } = await flowView(t.db, seat.id);
  for (const client of clients) client.close();
  if (view.kind !== "link") throw new Error("expected a link");
  expect(view.url).toBe(`https://example.org/survey?seat=${seat.id}&who=a%26b%3Dc%2Fd`);
});

test("an id with a character that can't be stored is no id, and odd names from Prolific are dropped", async () => {
  const l = await launched();
  const bad = await enterByStudy(one.url, l.code, undefined, { pid: "SECRET-ONE\u0000tail" });
  expect(bad.status).toBe(400);
  expect(bad.body).toEqual({ error: "no-id", source: "prolific" });

  const ada = pid();
  const entered = await enterByStudy(one.url, l.code, undefined, {
    pid: ada,
    study: "s\u0000x",
    session: "fine-1",
  });
  expect(entered.status).toBe(200);
  const [saved] = await people(l.launchId);
  expect(saved).toMatchObject({
    externalId: ada,
    externalStudyId: null,
    externalSessionId: "fine-1",
  });
  expect(said.join("\n")).not.toContain("SECRET-ONE");
});

test("when entering fails inside the server, the id still isn't logged", async () => {
  const l = await launched();
  const ada = pid();
  // The check of the blocklist can't run, as if the database had failed part way.
  await t.db.execute(sql`alter table blocked_ids rename to blocked_ids_away`);
  try {
    const failed = await enterByStudy(one.url, l.code, undefined, from(ada));
    expect(failed.status).toBe(500);
    expect(failed.body).toEqual({ error: "failed" });
  } finally {
    await t.db.execute(sql`alter table blocked_ids_away rename to blocked_ids`);
  }
  expect(said.some((line) => line.startsWith("A request failed"))).toBe(true);
  expect(said.join("\n")).not.toContain(ada);
  // And the next person isn't held up by it.
  expect((await enterAs(one, l.code, ada)).resumed).toBe(false);
});

test("no id any of these tests used is in what the server logged", () => {
  expect(used.size).toBeGreaterThan(10);
  const all = said.join("\n");
  for (const id of used) expect(all).not.toContain(id);
});
