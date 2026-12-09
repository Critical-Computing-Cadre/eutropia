import { importStudy, launchStudy, participants, scriptLines } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { exportStudy, readCsv } from "@eutropia/study-export";
import { parseStudy } from "@eutropia/study-files";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { startServer } from "./server.ts";
import {
  connectWithSession,
  type EnteredBody,
  enterByStudy,
  type TestClient,
} from "./test-client.ts";

let t: TestDb;
type Copy = { url: string; close(): Promise<void> };
let one: Copy;
let two: Copy;
const open: TestClient[] = [];

async function startCopy(): Promise<Copy> {
  const server = await startServer({ port: 0, databaseUrl: t.url, sweepMs: 100 });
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

/**
 * One person and two scripted members: consent, one scripted round, a question, a debrief and
 * the end. No lobby: the world is made at the door.
 */
async function launched(seconds = 8, more: Record<string, unknown> = {}) {
  const checked = parseStudy({
    name: `scripts-${crypto.randomUUID()}`,
    title: "A scripted group",
    seats: [{ key: "me" }, { key: "m1", scripted: true }, { key: "m2", scripted: true }],
    channels: [{ key: "main" }],
    delay: { kind: "fixed", ms: 3000 },
    scripts: {
      cousins: {
        group: { name: "Cousins" },
        cast: { m1: { name: "Priya" }, m2: { name: "Arjun" } },
        preview: "Priya: did you see this?",
        lines: [
          { at: 1, seat: "m1", text: "did you see this?" },
          { at: 3, seat: "m2", text: "no way" },
        ],
      },
    },
    flow: [
      { key: "consent", step: "page", blocks: text("Do you agree?") },
      {
        key: "round",
        step: "rounds",
        channel: "main",
        seconds,
        start: "first",
        count: 1,
        script: "cousins",
      },
      {
        key: "after",
        step: "questions",
        title: "After",
        questions: [{ key: "sure", kind: "scale", text: "Sure?", min: 1, max: 5 }],
      },
      { key: "debrief", step: "page", blocks: text("They were scripted.") },
      { key: "done", step: "end", blocks: text("Thanks.") },
    ],
    tellings: { debrief: "debrief" },
    ...more,
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  return { ...version, ...launch };
}

async function arrive(copy: Copy, code: string) {
  const entered = await enterByStudy(copy.url, code);
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  const session = (entered.body as EnteredBody).session;
  const client = await connectWithSession(copy.url, session);
  open.push(client);
  return { client, session };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("the world is made at the door, with its scripted members, who wait for the person", async () => {
  const launch = await launched();
  const { client } = await arrive(one, launch.code);
  await client.waitForStage("consent", 5000);
  expect(client.seat).toBe("me");

  const people = await t.db
    .select({ agent: participants.agent, scripted: participants.scripted })
    .from(participants)
    .where(eq(participants.launchId, launch.launchId));
  expect(people.toSorted((a, b) => Number(a.scripted) - Number(b.scripted))).toEqual([
    { agent: null, scripted: false },
    { agent: null, scripted: true },
    { agent: null, scripted: true },
  ]);

  // The round is on the chat list, and hasn't started.
  client.continueFrom("consent");
  const listed = await client.waitForStage("round-1", 5000);
  expect(listed.view).toMatchObject({
    kind: "chats",
    group: { name: "Cousins", avatarUrl: null, preview: "Priya: did you see this?" },
  });
  await pause(1500);
  expect(client.items).toHaveLength(0);
  const [started] = await t.db.execute<{ n: number }>(sql`
    select count(*)::int as n from events
    where type = 'activity.started' and payload->>'stage' = 'round-1'
      and world_id = (select s.world_id from seats s join participants p on p.seat_id = s.id
        where p.launch_id = ${launch.launchId} limit 1)`);
  expect(started?.n).toBe(0);
});

test("opening the group starts the round, and its lines come on time, each after typing, and nobody answers", async () => {
  const launch = await launched();
  const { client } = await arrive(one, launch.code);
  await client.waitForStage("consent", 5000);
  client.continueFrom("consent");
  await client.waitForStage("round-1", 5000);

  const opened = Date.now();
  client.sendRaw({ type: "open-chat", stage: "round-1" });
  await client.waitForOther((m) => m.type === "flow" && m.view.kind === "activity", 3000);
  expect(client.flow.view).toMatchObject({
    kind: "activity",
    group: {
      name: "Cousins",
      cast: { m1: { name: "Priya", avatarUrl: null }, m2: { name: "Arjun", avatarUrl: null } },
    },
  });
  // A second open, from another window, changes nothing.
  client.sendRaw({ type: "open-chat", stage: "round-1" });

  const typed = client.waitForOther(
    (m) => m.type === "typing" && m.seat === "m1" && m.on === true,
    3000,
  );
  const [first] = await client.waitForItems(1, 4000, "m1");
  await typed;
  const firstAt = Date.now() - opened;
  // On its time, and outside the delay rule, which would add three seconds.
  expect(firstAt).toBeGreaterThan(700);
  expect(firstAt).toBeLessThan(2200);
  expect(first?.delivery).toMatchObject({ text: "did you see this?", kind: "text" });

  await client.send("who are you?");
  const [second] = await client.waitForItems(1, 4000, "m2");
  expect(second?.delivery.text).toBe("no way");
  expect(Date.now() - opened).toBeLessThan(4300);

  // The person's message gets no answer, and the round ends by its timer.
  await client.waitForStage("after", 9000);
  const fromMembers = client.items.filter((item) => item.delivery.fromSeat !== "me");
  expect(fromMembers.map((item) => item.delivery.text)).toEqual(["did you see this?", "no way"]);

  // The members went past the questions by themselves; the person answers, and goes on.
  client.answer("after", { sure: 4 });
  await client.waitForStage("debrief", 5000);
  client.continueFrom("debrief");
  await client.waitForStage("done", 5000);

  // Opened twice, and started once.
  const [opened2] = await t.db.execute<{ opens: number; starts: number }>(sql`
    select count(*) filter (where e.type = 'chat.opened')::int as opens,
      count(*) filter (where e.type = 'activity.started')::int as starts
    from events e where e.world_id = (select s.world_id from seats s
      join participants p on p.seat_id = s.id where p.launch_id = ${launch.launchId} limit 1)`);
  expect(opened2).toEqual({ opens: 1, starts: 1 });

  // The export says who was a person and who was scripted.
  const files = await exportStudy(t.db, launch.studyId, { by: "a test" });
  const people = readCsv(files.get("people.csv") ?? "");
  expect(people.map((row) => row.kind).toSorted()).toEqual(["person", "scripted", "scripted"]);
  expect(people.find((row) => row.kind === "person")?.ending).toBe("finished");
});

test("lines survive a restart, and two copies never send one twice", async () => {
  const launch = await launched();
  const three = await startCopy();
  const { client, session } = await arrive(three, launch.code);
  await client.waitForStage("consent", 5000);
  client.continueFrom("consent");
  await client.waitForStage("round-1", 5000);
  client.sendRaw({ type: "open-chat", stage: "round-1" });
  await client.waitForOther((m) => m.type === "flow" && m.view.kind === "activity", 3000);
  // The copy that started the round goes before any line is due. The others play them.
  await three.close();

  const back = await connectWithSession(one.url, session);
  open.push(back);
  await back.waitForItems(2, 6000);
  await pause(1000);
  const lines = await t.db
    .select({ line: scriptLines.line, outcome: scriptLines.outcome })
    .from(scriptLines)
    .innerJoin(participants, eq(participants.seatId, scriptLines.seatId))
    .where(eq(participants.launchId, launch.launchId))
    .orderBy(scriptLines.line);
  expect(lines).toEqual([
    { line: 0, outcome: "sent" },
    { line: 1, outcome: "sent" },
  ]);
  const [sent] = await t.db.execute<{ n: number }>(sql`
    select count(*)::int as n from messages m
    join participants p on p.seat_id = m.from_seat_id
    where p.launch_id = ${launch.launchId} and p.scripted`);
  expect(sent?.n).toBe(2);
  expect(back.items.filter((item) => item.delivery.fromSeat !== "me")).toHaveLength(2);
});

test("a person who leaves ends the round, and no line comes after", async () => {
  const launch = await launched(20);
  const { client } = await arrive(one, launch.code);
  await client.waitForStage("consent", 5000);
  client.continueFrom("consent");
  await client.waitForStage("round-1", 5000);
  client.sendRaw({ type: "open-chat", stage: "round-1" });
  await client.waitForItems(1, 4000, "m1");
  client.sendRaw({ type: "leave" });
  await pause(3500);
  const lines = await t.db
    .select({ line: scriptLines.line, outcome: scriptLines.outcome })
    .from(scriptLines)
    .innerJoin(participants, eq(participants.seatId, scriptLines.seatId))
    .where(eq(participants.launchId, launch.launchId))
    .orderBy(scriptLines.line);
  expect(lines).toEqual([
    { line: 0, outcome: "sent" },
    { line: 1, outcome: "closed" },
  ]);
});

/** The study's made-up chats, and a script that sets the scene, for the Messenger look. */
const messenger = {
  chats: [
    { key: "family", name: "Family", last: "Mummy: Khana kha liya?", time: "6:12 pm" },
    { key: "office", name: "Office", last: "Meeting moved to 3" },
  ],
  scripts: {
    cousins: {
      group: { name: "Cousins" },
      cast: { m1: { name: "Priya" }, m2: { name: "Arjun" } },
      preview: "Priya: did you see this?",
      unread: 2,
      before: [{ date: "Today" }, { system: "Priya added you" }],
      lines: [{ at: 1, seat: "m1", text: "did you see this?" }],
    },
  },
};

/** The events of a type for the launch's one world, with their payloads. */
async function eventsOf(launchId: string, type: string) {
  return t.db.execute<{ payload: Record<string, unknown> }>(sql`
    select e.payload from events e
    where e.type = ${type} and e.world_id = (select s.world_id from seats s
      join participants p on p.seat_id = s.id where p.launch_id = ${launchId} limit 1)
    order by e.id`);
}

test("the chat list has the study's other chats and the group's unread count; the group, its scene", async () => {
  const launch = await launched(8, messenger);
  const { client } = await arrive(one, launch.code);
  await client.waitForStage("consent", 5000);
  client.continueFrom("consent");
  const listed = await client.waitForStage("round-1", 5000);
  expect(listed.view).toMatchObject({
    kind: "chats",
    group: { name: "Cousins", unread: 2 },
    others: [
      {
        key: "family",
        name: "Family",
        avatarUrl: null,
        last: "Mummy: Khana kha liya?",
        time: "6:12 pm",
      },
      { key: "office", name: "Office", avatarUrl: null, last: "Meeting moved to 3", time: null },
    ],
  });
  client.sendRaw({ type: "open-chat", stage: "round-1" });
  await client.waitForOther((m) => m.type === "flow" && m.view.kind === "activity", 3000);
  expect(client.flow.view).toMatchObject({
    group: {
      before: [
        { kind: "date", text: "Today" },
        { kind: "system", text: "Priya added you" },
      ],
    },
  });
});

test("tapping another chat or a call button is recorded, with no words, and opens nothing", async () => {
  const launch = await launched(8, messenger);
  const { client } = await arrive(one, launch.code);
  await client.waitForStage("consent", 5000);
  client.continueFrom("consent");
  await client.waitForStage("round-1", 5000);
  client.sendRaw({ type: "chat-tapped", stage: "round-1", chat: "family" });
  // A chat the study doesn't have isn't recorded.
  client.sendRaw({ type: "chat-tapped", stage: "round-1", chat: "nobody" });
  client.sendRaw({ type: "open-chat", stage: "round-1" });
  await client.waitForOther((m) => m.type === "flow" && m.view.kind === "activity", 3000);
  client.sendRaw({ type: "call", stage: "round-1", video: true });
  client.sendRaw({ type: "call", stage: "round-1", video: false });
  await pause(500);
  expect((await eventsOf(launch.launchId, "chat.tapped")).map((e) => e.payload)).toEqual([
    { stage: "round-1", chat: "family" },
  ]);
  expect((await eventsOf(launch.launchId, "call.tapped")).map((e) => e.payload)).toEqual([
    { stage: "round-1", kind: "video" },
    { stage: "round-1", kind: "voice" },
  ]);
  // Still on the chat: neither opened anything.
  expect(client.flow.view.kind).toBe("activity");
});

/** The Messenger look with the group reading the person's messages as `read` says. */
const reading = (read: unknown) => ({
  platform: { template: "messenger" },
  scripts: { cousins: { ...messenger.scripts.cousins, read } },
});

/** Into the round's chat, and one message sent: the person's own copy of it. */
async function sentOne(code: string) {
  const arrived = await arrive(one, code);
  await arrived.client.waitForStage("consent", 5000);
  arrived.client.continueFrom("consent");
  await arrived.client.waitForStage("round-1", 5000);
  arrived.client.sendRaw({ type: "open-chat", stage: "round-1" });
  await arrived.client.waitForOther((m) => m.type === "flow" && m.view.kind === "activity", 3000);
  await arrived.client.send("who are you?");
  const [mine] = await arrived.client.waitForItems(1, 3000, "me");
  if (!mine) throw new Error("expected the person's own copy");
  return { ...arrived, mine: mine.delivery };
}

const plus = (at: string, ms: number) => new Date(new Date(at).getTime() + ms).toISOString();

test("a person's message is delivered when the members have it, and read when the script says", async () => {
  const launch = await launched(8, reading({ after: 5 }));
  const { client, session, mine } = await sentOne(launch.code);
  // The study's delay is three seconds; the group reads it five seconds after that.
  expect(mine.ticks).toEqual({
    deliveredAt: plus(mine.sentAt, 3000),
    readAt: plus(mine.sentAt, 8000),
  });

  // Coming back shows the same ticks: they're the server's, not the app's.
  client.close();
  const again = await connectWithSession(one.url, session);
  open.push(again);
  const [back] = await again.waitForItems(1, 3000, "me");
  expect(back?.delivery.ticks).toEqual(mine.ticks);

  // The export has when each member read it.
  const files = await exportStudy(t.db, launch.studyId, { by: "a test" });
  const copies = readCsv(files.get("shown.csv") ?? "").filter(
    (row) => row.message_id === mine.messageId,
  );
  const readAt = (row: Record<string, string | undefined>) =>
    row.read_at ? new Date(row.read_at).toISOString() : "";
  expect(copies.map((row) => [row.to_seat, readAt(row)]).toSorted()).toEqual([
    ["m1", plus(mine.sentAt, 8000)],
    ["m2", plus(mine.sentAt, 8000)],
    ["me", ""],
  ]);
});

test("a group that never reads leaves the person's message delivered", async () => {
  const launch = await launched(8, reading("never"));
  const { mine } = await sentOne(launch.code);
  expect(mine.ticks).toEqual({ deliveredAt: plus(mine.sentAt, 3000), readAt: null });
});

test("a Plain study sends no ticks", async () => {
  const launch = await launched(8, { scripts: messenger.scripts });
  const { mine } = await sentOne(launch.code);
  expect(mine.ticks).toBeNull();
});
