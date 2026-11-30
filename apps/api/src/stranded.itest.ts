import {
  connections,
  importStudy,
  launchStudy,
  participants,
  sessions,
  studyVersions,
} from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "./server.ts";
import {
  connectWithSession,
  type EnteredBody,
  enterByStudy,
  type TestClient,
} from "./test-client.ts";

// What the review of step 5 found: ways a participant could be left waiting with no way on.

let t: TestDb;
let one: { url: string; close(): Promise<void> };
let two: { url: string; close(): Promise<void> };
const open: TestClient[] = [];
const GRACE = 5;

async function startCopy() {
  const server = await startServer({ port: 0, databaseUrl: t.url, sweepMs: 200, refreshMs: 300 });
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
const consent = { key: "consent", step: "page", blocks: text("Agree?"), decline: "No" };
const page = { key: "instructions", step: "page", blocks: text("Here's what to do.") };
const chat = { key: "chat", step: "activity", channel: "main", seconds: 60, start: "together" };

async function launched(flow: unknown[], others: "end" | "continue") {
  const checked = parseStudy({
    name: `stranded-${crypto.randomUUID()}`,
    title: "A study someone could be stranded in",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    recruit: { from: "prolific" },
    dropout: { graceSeconds: GRACE, others },
    flow: [...flow, { key: "done", step: "end", blocks: text("Thank you.") }],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  return { ...version, ...launch };
}

const pid = () => `pid-${crypto.randomUUID()}`;

async function arrive(copy: { url: string }, code: string, id = pid()) {
  const entered = await enterByStudy(copy.url, code, undefined, { pid: id });
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  const { session } = entered.body as EnteredBody;
  const client = await connectWithSession(copy.url, session);
  open.push(client);
  return { client, id, session };
}

/** Two people matched at the door, both on the first stage after the lobby. */
async function pair(code: string) {
  const a = await arrive(one, code);
  const b = await arrive(two, code);
  await vi.waitFor(() => expect([a.client.seat, b.client.seat]).toEqual(["a", "b"]));
  return { a, b };
}

const person = async (id: string) => {
  const [found] = await t.db.select().from(participants).where(eq(participants.externalId, id));
  if (!found) throw new Error("expected a participant");
  return found;
};

test("a partner who declines after being matched ends it for the one waiting", async () => {
  // No lobby stage of its own, so people are matched at the door and give consent in a seat.
  const l = await launched([consent, chat], "end");
  const { a, b } = await pair(l.code);
  a.client.continueFrom("consent");
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("waiting"));
  b.client.decline("consent");
  await vi.waitFor(() => expect(a.client.flow.view).toMatchObject({ ending: "partner-left" }), {
    timeout: 3000,
  });
  expect((await person(b.id)).ending).toBe("declined");
});

test("where the study says carry on, a partner who declines lets the other start alone", async () => {
  const l = await launched([consent, chat], "continue");
  const { a, b } = await pair(l.code);
  a.client.continueFrom("consent");
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("waiting"));
  b.client.decline("consent");
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("activity"), { timeout: 3000 });
  expect(a.client.flow.partner).toEqual({ state: "gone" });
});

test("where the study says carry on, a partner dropped before a chat that starts together doesn't hold it up", async () => {
  const l = await launched([{ key: "lobby", step: "lobby" }, page, chat], "continue");
  const { a, b } = await pair(l.code);
  a.client.continueFrom("instructions");
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("waiting"));
  b.client.close();
  await vi.waitFor(async () => expect((await person(b.id)).awaySince).toBeInstanceOf(Date));
  await t.db
    .update(participants)
    .set({ awaySince: sql`clock_timestamp() - ${`${GRACE + 1} seconds`}::interval` })
    .where(eq(participants.externalId, b.id));
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("activity"), { timeout: 3000 });
  expect((await person(b.id)).ending).toBe("dropped");
});

test("a change that reaches someone without its news still reaches them", async () => {
  const l = await launched([page, { key: "lobby", step: "lobby" }, chat], "end");
  const a = await arrive(one, l.code);
  expect(a.client.flow.view.kind).toBe("page");
  // Past the connection's own first look, so only a later look can find what changes next.
  await new Promise((resolve) => setTimeout(resolve, 500));
  // As if the news of it were lost on the way, which the server must notice by itself.
  await t.db
    .update(participants)
    .set({ stageKey: "lobby", flowVersion: sql`${participants.flowVersion} + 1` })
    .where(eq(participants.externalId, a.id));
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("lobby"), { timeout: 4000 });
});

test("someone who never opened their page, or whose going wasn't noted, is counted as away", async () => {
  const l = await launched([{ key: "lobby", step: "lobby" }, chat], "end");
  // Entered and never connected.
  const entered = await enterByStudy(one.url, l.code, undefined, { pid: "pid-never-came" });
  expect(entered.status).toBe(200);
  await t.db
    .update(participants)
    .set({ createdAt: sql`clock_timestamp() - interval '2 minutes'` })
    .where(eq(participants.externalId, "pid-never-came"));
  await vi.waitFor(
    async () => expect((await person("pid-never-came")).awaySince).toBeInstanceOf(Date),
    { timeout: 3000 },
  );

  // In a pair: b's connection is gone without anything having said so.
  const { a, b } = await pair(l.code);
  const went = await person(b.id);
  b.client.close();
  await vi.waitFor(async () => expect((await person(b.id)).awaySince).toBeInstanceOf(Date));
  await t.db.update(participants).set({ awaySince: null }).where(eq(participants.id, went.id));
  await t.db
    .update(participants)
    .set({ createdAt: sql`clock_timestamp() - interval '2 minutes'` })
    .where(eq(participants.id, went.id));
  await vi.waitFor(async () => expect((await person(b.id)).awaySince).toBeInstanceOf(Date), {
    timeout: 3000,
  });
  await vi.waitFor(() => expect(a.client.flow.partner).toMatchObject({ state: "away" }));
});

test("someone marked away who is connected is counted as here again", async () => {
  const l = await launched([{ key: "lobby", step: "lobby" }, chat], "end");
  const { a, b } = await pair(l.code);
  await t.db
    .update(participants)
    .set({ awaySince: sql`clock_timestamp()` })
    .where(eq(participants.externalId, b.id));
  await vi.waitFor(async () => expect((await person(b.id)).awaySince).toBeNull(), {
    timeout: 3000,
  });
  expect(a.client.flow.partner).toEqual({ state: "here" });
});

test("one waiting person whose study can't be read doesn't stop the others being let go", async () => {
  // A launch whose frozen study is broken, with someone waiting in it long past any limit.
  const broken = await launched([{ key: "lobby", step: "lobby" }, chat], "end");
  const [stuck] = await t.db
    .insert(participants)
    .values({
      launchId: broken.launchId,
      stageKey: "lobby",
      waitingSince: sql`clock_timestamp() - interval '1 hour'`,
    })
    .returning({ id: participants.id });
  const [session] = await t.db
    .insert(sessions)
    .values({ participantId: stuck?.id ?? "", tokenHash: crypto.randomUUID() })
    .returning({ id: sessions.id });
  await t.db.insert(connections).values({
    participantId: stuck?.id ?? "",
    sessionId: session?.id ?? "",
    copyId: "a-test",
  });
  await t.db
    .update(studyVersions)
    .set({ definition: { broken: true } })
    .where(eq(studyVersions.id, broken.versionId));

  // Someone else, elsewhere, who has been away from the lobby long past the grace period.
  const l = await launched([{ key: "lobby", step: "lobby" }, chat], "end");
  const gone = await arrive(one, l.code);
  gone.client.close();
  await vi.waitFor(async () => expect((await person(gone.id)).awaySince).toBeInstanceOf(Date));
  await t.db
    .update(participants)
    .set({ awaySince: sql`clock_timestamp() - ${`${GRACE + 1} seconds`}::interval` })
    .where(eq(participants.externalId, gone.id));
  await vi.waitFor(async () => expect((await person(gone.id)).ending).toBe("dropped"), {
    timeout: 3000,
  });
  // Tidy, so no later look trips on it.
  await t.db.delete(connections).where(eq(connections.participantId, stuck?.id ?? ""));
});
