import {
  activityRuns,
  connections,
  events,
  importStudy,
  launchStudy,
  participants,
  worlds,
} from "@eutropia/db";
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
    refreshMs: 300,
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
const GRACE = 5;

interface Options {
  others?: "end" | "continue" | { goTo: string };
  /** Seconds the chat runs. */
  seconds?: number;
  /** A link out, between the lobby and the chat. */
  link?: boolean;
}

async function launched(options: Options = {}) {
  const checked = parseStudy({
    name: `dropouts-${crypto.randomUUID()}`,
    title: "A study people can drop out of",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    recruit: { from: "prolific" },
    dropout: { graceSeconds: GRACE, others: options.others ?? "end" },
    flow: [
      { key: "lobby", step: "lobby", waitSeconds: 10 },
      ...(options.link
        ? [{ key: "survey", step: "link", blocks: [], url: "https://example.org/s?seat={seat}" }]
        : []),
      {
        key: "chat",
        step: "activity",
        channel: "main",
        seconds: options.seconds ?? 60,
        start: "together",
      },
      {
        key: "after",
        step: "questions",
        title: "After",
        questions: [{ key: "how", kind: "text", text: "How was it?" }],
      },
      { key: "done", step: "end", blocks: text("Thank you.") },
    ],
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

/** Two people, matched, on the first stage after the lobby. */
async function pair(l: { code: string }) {
  const a = await arrive(one, l.code);
  const b = await arrive(two, l.code);
  await vi.waitFor(() => expect([a.client.seat, b.client.seat]).toEqual(["a", "b"]));
  return { a, b };
}

const person = async (id: string) => {
  const [found] = await t.db.select().from(participants).where(eq(participants.externalId, id));
  if (!found) throw new Error("expected a participant");
  return found;
};

/** Makes it look as if someone has been away for this long. They must already be away. */
async function awayFor(id: string, seconds: number) {
  await vi.waitFor(async () => expect((await person(id)).awaySince).toBeInstanceOf(Date));
  await t.db
    .update(participants)
    .set({ awaySince: sql`clock_timestamp() - ${`${seconds} seconds`}::interval` })
    .where(and(eq(participants.externalId, id), isNotNull(participants.awaySince)));
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 700));
const partnerOf = (client: TestClient) => client.flow.partner;

test("a partner who disconnects is waited for, and coming back in time changes nothing", async () => {
  const l = await launched();
  const { a, b } = await pair(l);
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("activity"));
  expect(partnerOf(a.client)).toEqual({ state: "here" });

  b.client.close();
  await vi.waitFor(() => expect(partnerOf(a.client)).toMatchObject({ state: "away" }));
  const told = partnerOf(a.client);
  if (told?.state !== "away") throw new Error("expected away");
  // They have the grace period, counted from when they went.
  const away = (await person(b.id)).awaySince;
  expect(Date.parse(told.until) - (away?.getTime() ?? 0)).toBe(GRACE * 1000);
  const went = await person(b.id);
  const logged = await t.db
    .select()
    .from(events)
    .where(and(eq(events.type, "participant.away"), eq(events.participantId, went.id)));
  expect(logged).toHaveLength(1);

  const back = await connectWithSession(two.url, b.session);
  open.push(back);
  await vi.waitFor(() => expect(partnerOf(a.client)).toEqual({ state: "here" }));
  expect(back.seat).toBe("b");
  expect(back.flow.view.kind).toBe("activity");
  expect((await person(b.id)).awaySince).toBeNull();
  await settle();
  expect((await person(a.id)).ending).toBeNull();
  expect((await person(b.id)).ending).toBeNull();
  const returned = (
    await t.db.select().from(events).where(eq(events.type, "participant.back"))
  ).map((event) => event.payload as { participantId: string; awayMs: number });
  expect(returned.some((payload) => payload.awayMs >= 0)).toBe(true);
});

test("a partner who doesn't come back is dropped, and the one who stayed is let go with a code", async () => {
  const l = await launched();
  const { a, b } = await pair(l);
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("activity"));
  b.client.close();
  await awayFor(b.id, GRACE - 2);
  await settle();
  expect((await person(b.id)).ending).toBeNull();

  await awayFor(b.id, GRACE + 1);
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("end"), { timeout: 3000 });
  expect(a.client.flow.view).toMatchObject({
    ending: "partner-left",
    completion: { code: l.codes["partner-left"] },
  });
  expect((await person(b.id)).ending).toBe("dropped");
  expect((await person(a.id)).ending).toBe("partner-left");
  // The chat is over, for a reason that isn't its timer.
  const [run] = await t.db
    .select()
    .from(activityRuns)
    .innerJoin(worlds, eq(worlds.id, activityRuns.worldId))
    .where(eq(worlds.launchId, l.launchId));
  expect(run?.activity_runs).toMatchObject({ endReason: "dropout" });
  expect(run?.activity_runs.endedAt).toBeInstanceOf(Date);
  // Nothing a says now is taken.
  a.client.sendRaw({ type: "send", channel: "main", clientId: "too-late", text: "hello?" });
  await a.client.waitForOther((message) => message.type === "error", 2000);

  // The one who went comes back to find it over, with their own ending and its code.
  const back = await connectWithSession(two.url, b.session);
  open.push(back);
  expect(back.flow.view).toMatchObject({
    kind: "end",
    ending: "dropped",
    completion: { code: l.codes.dropped },
  });
  expect(JSON.stringify(back.frames)).not.toContain(l.codes["partner-left"]);
});

test("with a goTo rule, the one who stayed is sent on to that stage, told why, and finishes", async () => {
  const l = await launched({ others: { goTo: "after" } });
  const { a, b } = await pair(l);
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("activity"));
  b.client.close();
  await awayFor(b.id, GRACE + 1);
  const moved = await a.client.waitForStage("after", 3000);
  expect(moved.notice).toBe("partner-left");
  expect((await person(a.id)).ending).toBeNull();
  expect((await person(b.id)).ending).toBe("dropped");
  const [run] = await t.db
    .select()
    .from(activityRuns)
    .innerJoin(worlds, eq(worlds.id, activityRuns.worldId))
    .where(eq(worlds.launchId, l.launchId));
  expect(run?.activity_runs).toMatchObject({ endReason: "dropout" });

  a.client.answer("after", { how: "fine" });
  const done = await a.client.waitForStage("done", 2000);
  expect(done.notice).toBeNull();
  expect(done.view).toMatchObject({ ending: "finished", completion: { code: l.codes.finished } });
});

test("with a goTo rule, a chat under way stops even when nobody is left to move", async () => {
  const l = await launched({ others: { goTo: "after" } });
  const { a, b } = await pair(l);
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("activity"));
  // The partner's part is already over without the rule having run, as when someone's part ends
  // some other way: the one who leaves now is the last one taking part.
  await t.db.update(participants).set({ ending: "left" }).where(eq(participants.externalId, b.id));
  a.client.sendRaw({ type: "leave" });
  await vi.waitFor(async () => expect((await person(a.id)).ending).toBe("left"));
  const [run] = await t.db
    .select()
    .from(activityRuns)
    .innerJoin(worlds, eq(worlds.id, activityRuns.worldId))
    .where(eq(worlds.launchId, l.launchId));
  expect(run?.activity_runs).toMatchObject({ endReason: "dropout" });
  expect(run?.activity_runs.endedAt).toBeInstanceOf(Date);
  const moved = await t.db
    .select()
    .from(events)
    .where(and(eq(events.worldId, run?.worlds.id ?? ""), eq(events.type, "seat.moved")));
  expect(moved).toEqual([]);
});

test("where the study says carry on, the one who stayed is told and finishes", async () => {
  const l = await launched({ others: "continue", seconds: 2 });
  const { a, b } = await pair(l);
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("activity"));
  b.client.close();
  await awayFor(b.id, GRACE + 1);
  await vi.waitFor(() => expect(partnerOf(a.client)).toEqual({ state: "gone" }), { timeout: 3000 });
  expect(a.client.flow.view.kind).not.toBe("end");
  expect((await person(b.id)).ending).toBe("dropped");
  expect((await person(a.id)).ending).toBeNull();

  await a.client.waitForStage("after", 5000);
  a.client.answer("after", { how: "fine" });
  await a.client.waitForStage("done", 2000);
  expect(a.client.flow.view).toMatchObject({
    ending: "finished",
    completion: { code: l.codes.finished },
  });
});

test("coming back as the grace period ends is one or the other, never both", async () => {
  for (let round = 0; round < 20; round++) {
    const l = await launched();
    const { a, b } = await pair(l);
    b.client.close();
    await awayFor(b.id, GRACE);
    const back = await connectWithSession(round % 2 ? one.url : two.url, b.session);
    open.push(back);
    await settle();
    const [stayed, went] = [await person(a.id), await person(b.id)];
    if (went.ending === "dropped") {
      expect(stayed.ending).toBe("partner-left");
      expect(back.flow.view).toMatchObject({ kind: "end", ending: "dropped" });
      await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("end"));
    } else {
      expect(went.ending).toBeNull();
      expect(stayed.ending).toBeNull();
      expect(went.awaySince).toBeNull();
      expect(back.flow.view.kind).not.toBe("end");
      await vi.waitFor(() => expect(partnerOf(a.client)).toEqual({ state: "here" }));
    }
    a.client.close();
    back.close();
  }
}, 60_000);

test("someone whose server copy died is counted as away once it's noticed, and then dropped", async () => {
  const l = await launched();
  const { a, b } = await pair(l);
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("activity"));
  // As if the copy holding b's connection had died: the row is nobody's to keep fresh.
  const went = await person(b.id);
  await t.db
    .update(connections)
    .set({ copyId: "a-copy-that-died", seenAt: sql`clock_timestamp() - interval '2 minutes'` })
    .where(eq(connections.participantId, went.id));
  await vi.waitFor(async () => expect((await person(b.id)).awaySince).toBeInstanceOf(Date), {
    timeout: 3000,
  });
  await vi.waitFor(() => expect(partnerOf(a.client)).toMatchObject({ state: "away" }));
  await awayFor(b.id, GRACE + 1);
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("end"), { timeout: 3000 });
  expect((await person(b.id)).ending).toBe("dropped");
});

test("someone who leaves the lobby keeps their place if they're back in time", async () => {
  const l = await launched();
  const first = await arrive(one, l.code);
  first.client.close();
  await vi.waitFor(async () => expect((await person(first.id)).awaySince).toBeInstanceOf(Date));

  // Nobody is matched with someone who isn't there.
  const second = await arrive(two, l.code);
  await settle();
  expect(second.client.seat).toBeNull();
  expect(await t.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(0);

  const back = await connectWithSession(one.url, first.session);
  open.push(back);
  // First to the lobby, first seat.
  await vi.waitFor(() => expect([back.seat, second.client.seat]).toEqual(["a", "b"]));
});

test("someone who leaves the lobby and stays away is dropped, and nobody waits for them", async () => {
  const l = await launched();
  const first = await arrive(one, l.code);
  first.client.close();
  await awayFor(first.id, GRACE + 1);
  await vi.waitFor(async () => expect((await person(first.id)).ending).toBe("dropped"), {
    timeout: 3000,
  });
  expect(await person(first.id)).toMatchObject({ seatId: null, waitingSince: null });
  const [b, c] = [await arrive(one, l.code), await arrive(two, l.code)];
  await vi.waitFor(() => expect([b.client.seat, c.client.seat]).toEqual(["a", "b"]));
});

test("nobody is dropped for being away at a survey", async () => {
  const l = await launched({ link: true });
  const { a, b } = await pair(l);
  expect(a.client.flow.view.kind).toBe("link");
  b.client.close();
  await awayFor(b.id, GRACE * 3);
  await settle();
  expect((await person(b.id)).ending).toBeNull();
  expect((await person(a.id)).ending).toBeNull();
  // And the one still here isn't shown a countdown for it.
  expect(partnerOf(a.client)).toEqual({ state: "here" });
});

test("after the chat has ended, going away costs nobody anything", async () => {
  const l = await launched({ seconds: 1 });
  const { a, b } = await pair(l);
  await a.client.waitForStage("after", 5000);
  await b.client.waitForStage("after", 5000);
  b.client.close();
  await awayFor(b.id, GRACE * 3);
  await settle();
  expect((await person(b.id)).ending).toBeNull();
  expect((await person(a.id)).ending).toBeNull();
  expect(partnerOf(a.client)).toEqual({ state: "here" });
  // They can come back and finish.
  const back = await connectWithSession(one.url, b.session);
  open.push(back);
  back.answer("after", { how: "fine" });
  await back.waitForStage("done", 2000);
});

test("one person in two browsers who closes one isn't away", async () => {
  const l = await launched();
  const { a, b } = await pair(l);
  const second = await connectWithSession(one.url, b.session);
  open.push(second);
  b.client.close();
  await settle();
  expect((await person(b.id)).awaySince).toBeNull();
  expect(partnerOf(a.client)).toEqual({ state: "here" });
});
