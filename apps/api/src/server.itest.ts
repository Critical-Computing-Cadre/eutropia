import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ServerMessage } from "@eutropia/core";
import {
  activityRuns,
  connections,
  createWorld,
  events,
  importStudy,
  seats,
  sessions,
} from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { readSince } from "./messages/read.ts";
import { startServer } from "./server.ts";
import { connect, type TestClient } from "./test-client.ts";

/** The blame study's rule, a tenth the size, so the tests are quick. */
const RULE = { kind: "by-length", baseMs: 300, perCharMs: 10, capMs: 600 } as const;

interface Copy {
  url: string;
  close(): Promise<void>;
}

let t: TestDb;
let one: Copy;
let two: Copy;
const open: TestClient[] = [];

async function startCopy(): Promise<Copy> {
  const server = await startServer({
    port: 0,
    databaseUrl: t.url,
    sweepMs: 200,
    // The real limit is 25 seconds. A short one keeps the test of it quick.
    silentAfterMs: 1500,
    // Likewise for how often a copy looks for connections another copy left behind.
    refreshMs: 400,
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

/** A fresh world. Returns each seat's link and seat id. */
async function world(delay: unknown = RULE, roles = ["a", "b"], more: object = {}) {
  const study = parseStudy({
    name: `study-${crypto.randomUUID()}`,
    title: "A test study",
    seats: roles.map((role) => ({ key: role })),
    channels: [{ key: "main" }],
    delay,
    ...more,
  });
  if (!study.ok) throw new Error(study.problems.join(" "));
  const { versionId } = await importStudy(t.db, study.study, await testTeam(t.db));
  const made = await createWorld(t.db, versionId);
  const find = (role: string) => {
    const seat = made.seats.find((s) => s.key === role);
    if (!seat) throw new Error(`This world has no seat ${role}.`);
    return seat;
  };
  return {
    worldId: made.worldId,
    link: (role: string) => find(role).token,
    seatId: (role: string) => find(role).seatId,
  };
}

async function join(copy: Copy, link: string, after = 0): Promise<TestClient> {
  // The test servers treat 1.5 seconds of silence as gone, so the clients speak up more often.
  const client = await connect(copy.url, link, after, 500);
  open.push(client);
  return client;
}

/** a on the first copy and b on the second, which is the case that matters. */
async function pair(delay: unknown = RULE) {
  const w = await world(delay);
  const a = await join(one, w.link("a"));
  const b = await join(two, w.link("b"));
  return { w, a, b };
}

function readyOf(client: TestClient) {
  const ready = client.others.find((message) => message.type === "ready");
  if (ready?.type !== "ready") throw new Error("This client was never told it could start.");
  return ready;
}

const isPresence = (role: string, online: boolean) => (message: ServerMessage) =>
  message.type === "presence" && message.seat === role && message.online === online;

// --- Getting in ---

test("the server answers a health check", async () => {
  const response = await fetch(`${one.url}/health`);
  expect(await response.json()).toEqual({ ok: true });
});

test("a made-up link is refused plainly", async () => {
  const response = await fetch(`${one.url}/enter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ link: "not-a-real-link" }),
  });
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "unknown-link" });

  const garbage = await fetch(`${one.url}/enter`, { method: "POST", body: "{{{" });
  expect(garbage.status).toBe(400);
});

test("a test link used twice gives two sessions that both work", async () => {
  const w = await world({ kind: "none" });
  const first = await join(one, w.link("a"));
  const second = await join(two, w.link("a"));
  const b = await join(two, w.link("b"));
  await b.send("to both");
  expect((await first.waitForItems(1, 2000))[0]?.delivery.text).toBe("to both");
  expect((await second.waitForItems(1, 2000))[0]?.delivery.text).toBe("to both");
});

test("entering gives the seat's key and the study's title", async () => {
  const w = await world();
  const response = await fetch(`${one.url}/enter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ link: w.link("b") }),
  });
  const body = (await response.json()) as { session: string; seat: string; title: string };
  expect(body.seat).toBe("b");
  expect(body.title).toBe("A test study");
  expect((body as { accent?: string }).accent).toBe("#1F5FBF");
  // The look, which the app draws before its socket connects. Left unset, Plain and light.
  expect(body).toMatchObject({ template: "plain", theme: "light" });
  expect(body.session.length).toBeGreaterThanOrEqual(32);
  expect(await t.db.$count(events, eq(events.type, "session.started"))).toBeGreaterThan(0);
});

test("anything before hello gets an error and a closed socket", async () => {
  const socket = new WebSocket(`${one.url.replace("http", "ws")}/ws`);
  const messages: string[] = [];
  const closed = new Promise<void>((resolve) => socket.addEventListener("close", () => resolve()));
  socket.addEventListener("message", (event) => messages.push(String(event.data)));
  await new Promise((resolve) => socket.addEventListener("open", resolve));
  socket.send(JSON.stringify({ type: "send", channel: "main", clientId: "1", text: "hi" }));
  await closed;
  expect(messages.map((m) => JSON.parse(m))).toEqual([{ type: "error", code: "no-session" }]);
});

test("a session that doesn't exist is refused", async () => {
  const socket = new WebSocket(`${one.url.replace("http", "ws")}/ws`);
  const messages: string[] = [];
  const closed = new Promise<void>((resolve) => socket.addEventListener("close", () => resolve()));
  socket.addEventListener("message", (event) => messages.push(String(event.data)));
  await new Promise((resolve) => socket.addEventListener("open", resolve));
  socket.send(JSON.stringify({ type: "hello", session: "nobody", after: 0 }));
  await closed;
  expect(messages.map((m) => JSON.parse(m))).toEqual([{ type: "error", code: "no-session" }]);
});

test("the server says what time it is when a client may start", async () => {
  const before = Date.now();
  const { a } = await pair();
  const told = new Date(a.serverTime).getTime();
  expect(Math.abs(told - before)).toBeLessThan(5000);
  expect(a.seat).toBe("a");
});

// --- The path of a message ---

test("a message is held by the rule and crosses copies", async () => {
  const { a, b } = await pair();
  const started = Date.now();
  await a.send("hello"); // 300 + 5 × 10 = 350 ms
  const [item] = await b.waitForItems(1, 2000);
  const took = Date.now() - started;
  expect(item?.delivery.text).toBe("hello");
  expect(item?.delivery.fromSeat).toBe("a");
  expect(item?.seq).toBe(1);
  expect(took).toBeGreaterThanOrEqual(340);
  expect(took).toBeLessThan(1200);
  const held = new Date(item?.delivery.deliverAt ?? 0).getTime();
  expect(held - new Date(item?.delivery.sentAt ?? 0).getTime()).toBe(350);
});

test("the sender gets their own message back at once, carrying their client id", async () => {
  const { a } = await pair();
  const started = Date.now();
  await a.send("mine", "my-client-id");
  const [own] = await a.waitForItems(1, 1000);
  expect(Date.now() - started).toBeLessThan(300);
  expect(own?.delivery).toMatchObject({ text: "mine", fromSeat: "a", clientId: "my-client-id" });
});

test("a short message doesn't overtake a long one", async () => {
  const { a, b } = await pair();
  await a.send("x".repeat(30)); // 600 ms
  await a.send("ok"); // 320 ms by the rule, but it waits
  const got = await b.waitForItems(2, 3000);
  expect(got.map((item) => item.delivery.text)).toEqual(["x".repeat(30), "ok"]);
});

test("a resend is recorded once", async () => {
  const { a, b } = await pair();
  const first = await a.send("once", "same-id");
  const second = await a.send("once", "same-id");
  expect(second.messageId).toBe(first.messageId);
  await b.waitForItems(1, 2000);
  await sleep(500);
  expect(b.items).toHaveLength(1);
});

test("two copies deliver a burst of 20 exactly once each", async () => {
  const { a, b } = await pair();
  const texts = Array.from({ length: 20 }, (_, i) => `burst ${i}`);
  for (const text of texts) await a.send(text);
  const got = await b.waitForItems(20, 5000);
  await sleep(500);
  expect(b.items).toHaveLength(20);
  expect(got.map((item) => item.delivery.text)).toEqual(texts);
  expect(got.map((item) => item.seq)).toEqual(texts.map((_, i) => i + 1));
});

test("a burst from one person arrives in the order it was sent", async () => {
  const { a, b } = await pair();
  const texts = Array.from({ length: 30 }, (_, i) => `m${i}`);
  // Not awaited one by one: they go down the socket back to back, as after a reconnect.
  await Promise.all(texts.map((text) => a.send(text)));
  const got = await b.waitForItems(30, 5000);
  expect(got.map((item) => item.delivery.text)).toEqual(texts);
});

test("a held message survives the copy that accepted it stopping", async () => {
  const w = await world();
  const b = await join(two, w.link("b"));
  const three = await startCopy();
  const a = await connect(three.url, w.link("a"));
  await a.send("x".repeat(30)); // due in 600 ms
  await three.close();
  // Another copy's regular look finds it.
  const [item] = await b.waitForItems(1, 3000);
  expect(item?.delivery.text).toBe("x".repeat(30));
});

test("a 20,000-character message with emoji and right-to-left text arrives whole", async () => {
  const { a, b } = await pair({ kind: "none" });
  const start = "👨‍👩‍👧 🇨🇦 مرحبا بالعالم ";
  const text = start + "é".repeat(20_000 - start.length);
  expect(text).toHaveLength(20_000);
  await a.send(text);
  const [item] = await b.waitForItems(1, 3000);
  expect(item?.delivery.text).toBe(text);
});

test("a message over the limit is refused, and the connection stays open", async () => {
  const { a, b } = await pair({ kind: "none" });
  a.sendRaw({ type: "send", channel: "main", clientId: "big", text: "x".repeat(100_001) });
  const refused = await a.waitForOther((m) => m.type === "error", 2000);
  expect(refused).toEqual({ type: "error", code: "too-long", clientId: "big" });
  a.sendRaw("not even an object");
  await a.send("still here");
  expect((await b.waitForItems(1, 2000))[0]?.delivery.text).toBe("still here");
});

test("a message that can't be stored gets an answer, not silence", async () => {
  const { a, b } = await pair({ kind: "none" });
  // Postgres can't store this character. The sender has to be told, with the id they sent.
  a.sendRaw({ type: "send", channel: "main", clientId: "nul", text: "bad\u0000text" });
  expect(await a.waitForOther((m) => m.type === "error", 2000)).toEqual({
    type: "error",
    code: "not-sent",
    clientId: "nul",
  });
  a.sendRaw({ type: "send", channel: "main", clientId: "empty", text: "   " });
  await a.waitForOther((m) => m.type === "error" && m.clientId === "empty", 2000);
  a.sendRaw({ type: "send", channel: "nowhere", clientId: "lost", text: "hi" });
  await a.waitForOther((m) => m.type === "error" && m.clientId === "lost", 2000);

  await a.send("still here");
  expect((await b.waitForItems(1, 2000))[0]?.delivery.text).toBe("still here");
  expect(b.items).toHaveLength(1);
});

// --- Coming back ---

test("someone who reconnects gets what came due while away, once", async () => {
  const { w, a, b } = await pair();
  b.close();
  await a.send("while away");
  await sleep(800); // it comes due with b gone
  const back = await join(two, w.link("b"), 0);
  const [item] = await back.waitForItems(1, 2000);
  expect(item?.delivery.text).toBe("while away");
  await sleep(400);
  expect(back.items).toHaveLength(1);
});

test("reconnecting gets a message due at the same moment as the last one seen", async () => {
  const { w, a, b } = await pair();
  // The short one waits for the long one, so both are due at the same moment.
  await a.send("x".repeat(30));
  await a.send("ok");
  const [first] = await b.waitForItems(1, 2000);
  b.close();
  await sleep(300);
  // b saw only the first before the connection dropped, and asks for what came after it.
  const back = await join(one, w.link("b"), first?.seq ?? 0);
  const got = await back.waitForItems(1, 2000);
  expect(got.map((item) => item.delivery.text)).toEqual(["ok"]);
  expect(got[0]?.seq).toBe(2);
});

test("with three people, coming back gets everything missed from both others, in order", async () => {
  const w = await world({ kind: "none" }, ["a", "b", "c"]);
  const a = await join(one, w.link("a"));
  const b = await join(two, w.link("b"));
  const c = await join(one, w.link("c"));
  await a.send("before");
  const [seen] = await c.waitForItems(1, 2000);
  c.close();
  await c.closed;

  await a.send("a1");
  await b.send("b1");
  await a.send("a2");
  await b.send("b2");
  await sleep(300);

  const back = await join(two, w.link("c"), seen?.seq ?? 0);
  const got = await back.waitForItems(4, 2000);
  expect(got.map((item) => item.delivery.text)).toEqual(["a1", "b1", "a2", "b2"]);
  expect(got.map((item) => item.seq)).toEqual([2, 3, 4, 5]);
  await sleep(300);
  expect(back.items).toHaveLength(4);
});

test("a server that stops records each departure once", async () => {
  const w = await world();
  const three = await startCopy();
  await connect(three.url, w.link("a"), 0, 500);
  await three.close();
  await sleep(300);
  const gone = await t.db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.seatId, w.seatId("a")), eq(events.type, "seat.disconnected")));
  expect(gone).toHaveLength(1);
});

test("a server that dies without saying goodbye stops counting as online", async () => {
  const w = await world();
  // A connection row left by a copy that crashed: fresh when a arrives, then never refreshed.
  const [session] = await t.db.select().from(sessions).limit(1);
  await t.db.insert(connections).values({
    participantId: session?.participantId ?? "",
    seatId: w.seatId("b"),
    sessionId: session?.id ?? "",
    copyId: "a-copy-that-died",
  });
  const a = await join(one, w.link("a"));
  expect(a.others[0]).toMatchObject({ type: "ready", others: [{ seat: "b", online: true }] });

  await t.db
    .update(connections)
    .set({ seenAt: new Date(Date.now() - 60_000) })
    .where(eq(connections.copyId, "a-copy-that-died"));
  await a.waitForOther(isPresence("b", false), 3000);
  expect(await t.db.$count(connections, eq(connections.copyId, "a-copy-that-died"))).toBe(0);
});

// --- Who's there ---

test("each side is told when the other arrives and leaves", async () => {
  const w = await world();
  const a = await join(one, w.link("a"));
  expect(a.others[0]).toMatchObject({ type: "ready", others: [{ seat: "b", online: false }] });

  const b = await join(two, w.link("b"));
  expect(b.others[0]).toMatchObject({ type: "ready", others: [{ seat: "a", online: true }] });
  await a.waitForOther(isPresence("b", true), 2000);

  b.close();
  await a.waitForOther(isPresence("b", false), 2000);
  const logged = await t.db
    .select({ type: events.type })
    .from(events)
    .where(
      and(
        eq(events.worldId, w.worldId),
        inArray(events.type, ["seat.connected", "seat.disconnected"]),
      ),
    );
  expect(logged.map((event) => event.type).sort()).toEqual([
    "seat.connected",
    "seat.connected",
    "seat.disconnected",
  ]);
});

test("someone with two windows open is still there when one closes", async () => {
  const w = await world();
  const a = await join(one, w.link("a"));
  const b1 = await join(one, w.link("b"));
  await join(two, w.link("b"));
  await a.waitForOther(isPresence("b", true), 2000);
  b1.close();
  await sleep(600);
  expect(a.others.some(isPresence("b", false))).toBe(false);
});

test("a connection that goes quiet without closing is noticed", async () => {
  const { w, a, b } = await pair();
  b.stopAnswering();
  // The test servers treat 1.5 seconds of silence as gone. The real limit is 25.
  await a.waitForOther(isPresence("b", false), 4000);
  await b.closed;
  const [gone] = await t.db
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.seatId, w.seatId("b")), eq(events.type, "seat.disconnected")));
  expect(gone?.payload).toMatchObject({ reason: "silent" });
});

test("typing crosses copies and is never a numbered item", async () => {
  const { w, a, b } = await pair();
  a.typing(true);
  a.typing(true); // Saying it twice changes nothing.
  const started = await b.waitForOther((m) => m.type === "typing", 2000);
  expect(started).toEqual({ type: "typing", seat: "a", channel: "main", on: true });
  a.typing(false);
  await b.waitForOther((m) => m.type === "typing" && !m.on, 2000);

  expect(b.others.filter((m) => m.type === "typing")).toHaveLength(2);
  expect(b.items).toHaveLength(0);
  expect(await readSince(t.db, w.seatId("b"), 0)).toEqual([]);
  const logged = await t.db
    .select({ type: events.type })
    .from(events)
    .where(
      and(
        eq(events.seatId, w.seatId("a")),
        inArray(events.type, ["typing.started", "typing.stopped"]),
      ),
    )
    // In the order they were logged: without this the database may give them in any order.
    .orderBy(events.id);
  expect(logged.map((event) => event.type)).toEqual(["typing.started", "typing.stopped"]);
});

// --- Features ---

const isTyping = (role: string) => (message: ServerMessage) =>
  message.type === "typing" && message.seat === role && message.on;

test("a seat with the typing indicator off isn't told who's typing", async () => {
  const w = await world({ kind: "none" }, ["a", "b"], {
    seats: [{ key: "a" }, { key: "b", features: { typingIndicator: false } }],
  });
  const a = await join(one, w.link("a"));
  const b = await join(two, w.link("b"));
  expect(readyOf(b).features.typingIndicator).toBe(false);
  expect(readyOf(a).features.typingIndicator).toBe(true);

  b.typing(true);
  await a.waitForOther(isTyping("b"), 2000);
  a.typing(true);
  // b's typing reached a, so a's has had as long to reach b.
  await sleep(300);
  expect(b.others.some((message) => message.type === "typing")).toBe(false);
});

test("a seat with online status off isn't told who's online", async () => {
  const w = await world({ kind: "none" }, ["a", "b"], {
    seats: [
      { key: "a", name: "Alex" },
      { key: "b", features: { onlineStatus: false } },
    ],
  });
  const a = await join(one, w.link("a"));
  const b = await join(two, w.link("b"));
  // b still learns who is in the world and what to call them, but not whether they're here.
  expect(readyOf(b).others).toEqual([{ seat: "a", name: "Alex", online: null, agent: false }]);
  await a.waitForOther(isPresence("b", true), 2000);
  expect(readyOf(a).others).toEqual([{ seat: "b", name: null, online: false, agent: false }]);

  a.close();
  const again = await join(one, w.link("a"));
  await again.waitForOther((message) => message.type === "ready", 2000);
  await sleep(300);
  expect(b.others.some((message) => message.type === "presence")).toBe(false);
});

test("a channel's label is on every delivery, except for a seat with labels off", async () => {
  const w = await world({ kind: "none" }, ["a", "b", "c"], {
    seats: [{ key: "a" }, { key: "b", features: { messageLabels: false } }, { key: "c" }],
    channels: [{ key: "main", label: "Suggested reply" }],
  });
  const a = await join(one, w.link("a"));
  const b = await join(two, w.link("b"));
  const c = await join(two, w.link("c"));
  await a.send("hello");
  expect((await a.waitForItems(1, 2000))[0]?.delivery.label).toBe("Suggested reply");
  expect((await c.waitForItems(1, 2000))[0]?.delivery.label).toBe("Suggested reply");
  expect((await b.waitForItems(1, 2000))[0]?.delivery.label).toBeNull();
  // What b was shown is what's stored for b.
  const stored = await readSince(t.db, w.seatId("b"), 0);
  expect(stored[0]?.delivery.label).toBeNull();
});

// --- The flow ---

/** A world of the day-out example: a page, questions, a chat, questions, a link, the end. */
async function dayOut() {
  const folder = path.resolve(import.meta.dirname, "../../../studies/examples/day-out");
  const loaded = await loadStudy(folder);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  return world({ kind: "none" }, ["a", "b"], { flow: loaded.study.flow });
}

test("a seat is told its place when it connects, and again when it changes", async () => {
  const w = await dayOut();
  const a = await join(one, w.link("a"));
  expect(a.flow.view).toMatchObject({ key: "welcome", kind: "page", step: 1, of: 6 });

  // The same seat open in a second window, on the other copy, follows along.
  const window = await join(two, w.link("a"));
  const b = await join(two, w.link("b"));
  a.continueFrom("welcome");
  const moved = await a.waitForStage("before", 2000);
  expect(moved.version).toBeGreaterThan(readyOf(a).flow.version);
  expect(moved.view.kind).toBe("questions");
  await window.waitForStage("before", 2000);

  // Someone who connects afterwards is told where the seat is now, not where it started.
  const late = await join(one, w.link("a"));
  expect(readyOf(late).flow.view.key).toBe("before");
  // And the other seat is where it was.
  expect(b.flow.view.key).toBe("welcome");
});

test("answers with a fault get the questions named, and good ones move on", async () => {
  const w = await dayOut();
  const a = await join(one, w.link("a"));
  a.continueFrom("welcome");
  await a.waitForStage("before", 2000);

  a.answer("before", { often: 9 });
  const refused = await a.waitForOther((message) => message.type === "error", 2000);
  expect(refused).toEqual({ type: "error", code: "bad-answers", questions: ["often", "weather"] });
  expect(a.flow.view.key).toBe("before");

  a.answer("before", { often: 2, weather: "out" });
  await a.waitForStage("chat", 2000);
});

test("a change this copy never heard about still reaches the app", async () => {
  const w = await dayOut();
  const a = await join(one, w.link("a"));
  // Moved behind the server's back, with no announcement.
  await t.db
    .update(seats)
    .set({ stageKey: "done", flowVersion: 99 })
    .where(eq(seats.id, w.seatId("a")));
  const flow = await a.waitForStage("done", 3000);
  expect(flow.version).toBe(99);
});

// --- The timed chat ---

/** A page, a chat of `seconds` that starts for both at once, and the end. */
function timed(seconds: number) {
  return world({ kind: "none" }, ["a", "b"], {
    flow: [
      { key: "welcome", step: "page", blocks: [] },
      { key: "chat", step: "activity", channel: "main", seconds, start: "together" },
      { key: "done", step: "end", blocks: [] },
    ],
  });
}

const isError = (code: string) => (message: ServerMessage) =>
  message.type === "error" && message.code === code;

test("a message sent from a page is refused, and the sender is told which one", async () => {
  const w = await timed(60);
  const a = await join(one, w.link("a"));
  a.sendRaw({ type: "send", channel: "main", clientId: "early", text: "too soon" });
  expect(await a.waitForOther(isError("closed"), 2000)).toEqual({
    type: "error",
    code: "closed",
    clientId: "early",
  });
});

test("the chat starts for both at once and ends on time by itself", async () => {
  const w = await timed(2);
  const a = await join(one, w.link("a"));
  const b = await join(two, w.link("b"));
  a.continueFrom("welcome");
  expect((await a.waitForStage("chat", 2000)).view.kind).toBe("waiting");

  b.continueFrom("welcome");
  const isChat = (client: TestClient) => () =>
    client.flow.view.kind === "activity" ? client.flow.view : undefined;
  const forA = await vi.waitUntil(isChat(a), 2000);
  const forB = await vi.waitUntil(isChat(b), 2000);
  expect(forA.endsAt).toBe(forB.endsAt);
  const endsAt = new Date(forA.endsAt ?? 0).getTime();

  await a.send("while it's open");
  expect((await b.waitForItems(1, 2000))[0]?.delivery.text).toBe("while it's open");

  // Nobody does anything, and both are moved on.
  await Promise.all([a.waitForStage("done", 4000), b.waitForStage("done", 4000)]);
  const [run] = await t.db.select().from(activityRuns).where(eq(activityRuns.worldId, w.worldId));
  const late = (run?.endedAt?.getTime() ?? 0) - endsAt;
  expect(late).toBeGreaterThanOrEqual(0);
  expect(late).toBeLessThan(500);

  a.sendRaw({ type: "send", channel: "main", clientId: "late", text: "too late" });
  await a.waitForOther(isError("closed"), 2000);
});

test("a chat ends on time though its server stopped and someone was away", async () => {
  const three = await startCopy();
  const w = await timed(2);
  const a = await join(three, w.link("a"));
  const b = await join(two, w.link("b"));
  a.continueFrom("welcome");
  b.continueFrom("welcome");
  await vi.waitUntil(() => b.flow.view.kind === "activity", 2000);

  // a's copy of the server goes away mid-chat, and a with it.
  await three.close();
  await a.closed;
  await b.waitForStage("done", 4000);

  // a comes back, to another copy, after it's over, and is told where things stand now.
  const back = await join(one, w.link("a"));
  expect(readyOf(back).flow.view.key).toBe("done");
});

test("typing stops, for the log and the partner, when the chat ends under it", async () => {
  const w = await timed(2);
  const a = await join(one, w.link("a"));
  const b = await join(two, w.link("b"));
  // On a page there's no chat to be typing in, whatever an app sends.
  a.typing(true);
  a.continueFrom("welcome");
  b.continueFrom("welcome");
  await vi.waitUntil(() => b.flow.view.kind === "activity", 2000);
  expect(b.others.some(isTyping("a"))).toBe(false);

  a.typing(true);
  await b.waitForOther(isTyping("a"), 2000);
  await a.waitForStage("done", 4000);
  // a's app never says it stopped. The server does, because the chat is over.
  await b.waitForOther(
    (message) => message.type === "typing" && message.seat === "a" && !message.on,
    2000,
  );
  const logged = await t.db
    .select({ type: events.type })
    .from(events)
    .where(
      and(
        eq(events.seatId, w.seatId("a")),
        inArray(events.type, ["typing.started", "typing.stopped"]),
      ),
    )
    // In the order they were logged: without this the database may give them in any order.
    .orderBy(events.id);
  expect(logged.map((event) => event.type)).toEqual(["typing.started", "typing.stopped"]);
});

test("when the server can't do what was asked, the app is told, not left waiting", async () => {
  const w = await dayOut();
  const a = await join(one, w.link("a"));
  a.continueFrom("welcome");
  await a.waitForStage("before", 2000);
  // The answers table is taken away for a moment, as any database trouble might.
  await t.db.execute(sql`alter table answers rename to answers_away`);
  const complaints = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    a.answer("before", { often: 2, weather: "out" });
    expect(await a.waitForOther(isError("failed"), 2000)).toEqual({
      type: "error",
      code: "failed",
    });
  } finally {
    complaints.mockRestore();
    await t.db.execute(sql`alter table answers_away rename to answers`);
  }
  a.answer("before", { often: 2, weather: "out" });
  await a.waitForStage("chat", 2000);
});
