import path from "node:path";
import { blockIds, events, importStudy, launchStudy, participants, stopLaunch } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer } from "./server.ts";
import { type EnteredBody, enterWith } from "./test-client.ts";

// The same rules as a Prolific id (enter-prolific.itest.ts), for an id from a panel's link (ADR 40).

const examples = path.resolve(import.meta.dirname, "../../../studies/examples");
const LINKS = { finished: "https://panel.example/complete?uid={id}" };

let t: TestDb;
let server: { url: string; close(): Promise<void> };

beforeAll(async () => {
  t = await withTestDb();
  const started = await startServer({ port: 0, databaseUrl: t.url, sweepMs: 200 });
  server = { url: `http://127.0.0.1:${started.port}`, close: started.close };
});
afterAll(async () => {
  await server.close();
  await t.close();
});

const id = () => `panel-${crypto.randomUUID()}`;

/** The day-out example under a new name, recruiting as given, imported into one team. */
async function imported(recruit: object, teamId?: string) {
  const loaded = await loadStudy(path.join(examples, "day-out"));
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const checked = parseStudy({
    ...loaded.study,
    name: `day-out-${crypto.randomUUID()}`,
    recruit,
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const team = teamId ?? (await testTeam(t.db));
  return { teamId: team, ...(await importStudy(t.db, checked.study, team)) };
}

async function launch(version: { studyId: string; versionId: string }) {
  const made = await launchStudy(t.db, { ...version, by: "a test" });
  if (made.status !== "launched") throw new Error("expected a launch");
  return made;
}

async function launched(recruit: object = { from: "link", links: LINKS }, teamId?: string) {
  const version = await imported(recruit, teamId);
  return { ...version, ...(await launch(version)) };
}

async function enterAs(code: string, panelId: string, session?: string) {
  const entered = await enterWith(server, { study: code, session, link: { id: panelId } });
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  return entered.body as EnteredBody;
}

const people = (launchId: string) =>
  t.db.select().from(participants).where(eq(participants.launchId, launchId));

test("a link study opened with no id, or with only a Prolific id, says it wants a link's id", async () => {
  const l = await launched();
  for (const body of [{ study: l.code }, { study: l.code, prolific: { pid: id() } }]) {
    const answer = await enterWith(server, body);
    expect(answer.status).toBe(400);
    expect(answer.body).toEqual({ error: "no-id", source: "link" });
  }
  expect(await people(l.launchId)).toHaveLength(0);
});

test("an id from the link is one person, from any browser, kept with the source link", async () => {
  const l = await launched();
  const ada = id();
  const first = await enterAs(l.code, ada);
  expect(first).toMatchObject({ seat: null, resumed: false });
  const back = await enterAs(l.code, ada);
  expect(back).toMatchObject({ resumed: true });
  expect(back.session).not.toBe(first.session);
  const all = await people(l.launchId);
  expect(all).toHaveLength(1);
  expect(all[0]).toMatchObject({
    source: "link",
    externalId: ada,
    externalStudyId: null,
    externalSessionId: null,
  });
});

test("a kept session with another id in the address is someone else", async () => {
  const l = await launched();
  const first = await enterAs(l.code, id());
  const second = await enterAs(l.code, id(), first.session);
  expect(second).toMatchObject({ resumed: false });
  expect(await people(l.launchId)).toHaveLength(2);
});

test("an id from an earlier launch, and a blocked link id, are turned away", async () => {
  const version = await imported({ from: "link", links: LINKS });
  const [returning, blocked] = [id(), id()];
  const pilot = await launch(version);
  await enterAs(pilot.code, returning);
  await stopLaunch(t.db, version.studyId, "a test");
  const main = await launch(version);
  await blockIds(t.db, { teamId: version.teamId, source: "link", ids: [blocked] });

  for (const who of [returning, blocked]) {
    const answer = await enterWith(server, { study: main.code, link: { id: who } });
    expect(answer.status).toBe(403);
    // With the source, so the app doesn't tell them to return a Prolific submission.
    expect(answer.body).toEqual({ error: "not-eligible", source: "link" });
  }
  const refused = (await t.db.select().from(events).where(eq(events.type, "entry.refused")))
    .map((event) => event.payload as { launchId: string; reason: string; externalId: string })
    .filter((payload) => payload.launchId === main.launchId);
  expect(refused).toEqual([
    { launchId: main.launchId, reason: "taken-part", externalId: returning },
    { launchId: main.launchId, reason: "blocked", externalId: blocked },
  ]);
});

test("an id blocked as a Prolific id isn't blocked as a panel's", async () => {
  const l = await launched();
  const ada = id();
  await blockIds(t.db, { teamId: l.teamId, source: "prolific", ids: [ada] });
  expect(await enterAs(l.code, ada)).toMatchObject({ resumed: false });
});

test("the same id at Prolific and at a panel is two people", async () => {
  const byLink = await launched();
  const byProlific = await launched({ from: "prolific" }, byLink.teamId);
  const ada = id();
  await enterAs(byLink.code, ada);
  const there = await enterWith(server, { study: byProlific.code, prolific: { pid: ada } });
  expect(there.status).toBe(200);
  expect((await people(byLink.launchId))[0]).toMatchObject({ source: "link" });
  expect((await people(byProlific.launchId))[0]).toMatchObject({ source: "prolific" });
});
