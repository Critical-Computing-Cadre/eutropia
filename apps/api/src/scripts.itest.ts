import { importStudy, launchStudy, participants, scriptLines } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { exportStudy, readCsv } from "@eutropia/study-export";
import { parseStudy } from "@eutropia/study-files";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { forwardMessage, noteForwardSheet, openArticle } from "./forwards.ts";
import { Closed } from "./messages/accept.ts";
import { react } from "./reactions.ts";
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
  // Nor is a tap the app says came from a stage the person isn't on.
  client.sendRaw({ type: "chat-tapped", stage: "after", chat: "office" });
  client.sendRaw({ type: "call", stage: "consent", video: true });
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

/** Into the round's chat with the Messenger look, and its first line from m1. */
async function inTheChat(code: string) {
  const arrived = await arrive(one, code);
  const { client } = arrived;
  await client.waitForStage("consent", 5000);
  client.continueFrom("consent");
  await client.waitForStage("round-1", 5000);
  client.sendRaw({ type: "open-chat", stage: "round-1" });
  await client.waitForOther((m) => m.type === "flow" && m.view.kind === "activity", 3000);
  const [first] = await client.waitForItems(1, 4000, "m1");
  if (!first) throw new Error("expected the first line");
  return { ...arrived, first: first.delivery };
}

/** Waits to be told a message's reactions are these. */
const reactions = (client: TestClient, messageId: string, by: unknown[]) =>
  client.waitForOther(
    (m) =>
      m.type === "reactions" &&
      m.messageId === messageId &&
      JSON.stringify(m.by) === JSON.stringify(by),
    3000,
  );

test("a reaction made, changed and taken back is three rows, and the app is told each time", async () => {
  const launch = await launched(8, reading({ after: 5 }));
  const { client, session, first } = await inTheChat(launch.code);
  const react = (emoji: string | null) =>
    client.sendRaw({ type: "react", stage: "round-1", messageId: first.messageId, emoji });
  react("👍");
  await reactions(client, first.messageId, [{ seat: "me", emoji: "👍" }]);
  react("❤️");
  await reactions(client, first.messageId, [{ seat: "me", emoji: "❤️" }]);
  // Coming back, the app is told what's there now.
  client.close();
  const again = await connectWithSession(one.url, session);
  open.push(again);
  await reactions(again, first.messageId, [{ seat: "me", emoji: "❤️" }]);
  again.sendRaw({ type: "react", stage: "round-1", messageId: first.messageId, emoji: null });
  await reactions(again, first.messageId, []);

  const files = await exportStudy(t.db, launch.studyId, { by: "a test" });
  const rows = readCsv(files.get("reactions.csv") ?? "");
  expect(rows.map((row) => [row.message_id, row.seat, row.emoji])).toEqual([
    [first.messageId, "me", "👍"],
    [first.messageId, "me", "❤️"],
    [first.messageId, "me", ""],
  ]);
});

test("a reaction to a message outside the person's round is refused, and nothing is kept", async () => {
  const launch = await launched(3, reading({ after: 5 }));
  const { client, first } = await inTheChat(launch.code);
  client.sendRaw({
    type: "react",
    stage: "round-1",
    messageId: crypto.randomUUID(),
    emoji: "👍",
  });
  await client.waitForOther((m) => m.type === "error" && m.code === "not-sent", 3000);
  // Once the round is over, its messages can't be reacted to from the next stage.
  await client.waitForStage("after", 6000);
  client.sendRaw({ type: "react", stage: "after", messageId: first.messageId, emoji: "👍" });
  await client.waitForOther((m) => m.type === "error" && m.code === "closed", 3000);
  const [kept] = await t.db.execute<{ n: number }>(sql`
    select count(*)::int as n from reactions where message_id = ${first.messageId}`);
  expect(kept?.n).toBe(0);
});

/** A window, a member who quotes the first line, and one who reacts to the person's answer. */
const answering = {
  platform: { template: "messenger" },
  scripts: {
    cousins: {
      group: { name: "Cousins" },
      cast: { m1: { name: "Priya" }, m2: { name: "Arjun" } },
      lines: [
        { at: 0.5, seat: "m1", text: "did you see this?" },
        { at: 1, seat: "m2", text: "this one?", reply: 0 },
        {
          at: 1.5,
          seat: "m1",
          text: "Should I send it?",
          window: { seconds: 2, quick: [{ key: "no", text: "Don't" }] },
        },
        { after: "window", at: 0.2, seat: "m2", react: { to: "answer", with: "👍" } },
      ],
    },
  },
};

test("a member quotes a line, and reacts to the person's answer when the script says", async () => {
  const launch = await launched(8, answering);
  const { client, session, first } = await inTheChat(launch.code);
  const [quoting] = await client.waitForItems(1, 3000, "m2");
  const quote = {
    messageId: first.messageId,
    fromSeat: "m1",
    text: "did you see this?",
    kind: "text",
  };
  expect(quoting?.delivery.replyTo).toEqual(quote);

  // m1's question, the second of hers, opens the window.
  await client.waitForItems(2, 3000, "m1");
  client.sendRaw({ type: "quick", stage: "round-1", key: "no" });
  const [answer] = await client.waitForItems(1, 3000, "me");
  const answerId = answer?.delivery.messageId ?? "";
  await reactions(client, answerId, [{ seat: "m2", emoji: "👍" }]);

  // A quote of the person's own, sent with their message, survives coming back too.
  await client.send("which one?", undefined, "round-1", first.messageId);
  client.close();
  const again = await connectWithSession(one.url, session);
  open.push(again);
  const back = await again.waitForItems(5, 3000);
  expect(
    back.find((item) => item.delivery.messageId === quoting?.delivery.messageId)?.delivery.replyTo,
  ).toEqual(quote);
  expect(back.find((item) => item.delivery.text === "which one?")?.delivery.replyTo).toEqual(quote);
});

test("with no answer, a reaction to it is skipped, and the skip is recorded", async () => {
  const launch = await launched(8, answering);
  const { client } = await inTheChat(launch.code);
  await client.waitForStage("after", 12_000);
  const [line] = await t.db.execute<{ outcome: string }>(sql`
    select l.outcome from script_lines l join participants p on p.launch_id = ${launch.launchId}
    join seats s on s.id = p.seat_id where l.world_id = s.world_id and l.line = 3`);
  expect(line?.outcome).toBe("skipped");
  expect((await eventsOf(launch.launchId, "script.skipped")).map((e) => e.payload)).toEqual([
    { stage: "round-1", line: 3 },
  ]);
  const [kept] = await t.db.execute<{ n: number }>(sql`select count(*)::int as n from reactions r
    join seats s on s.id = r.seat_id join participants p on p.launch_id = ${launch.launchId}
    join seats me on me.id = p.seat_id where s.world_id = me.world_id`);
  expect(kept?.n).toBe(0);
});

/** The Messenger look with a fact-check card that opens an article, and chats to forward to. */
const withCard = (links?: "article" | "notice") => ({
  platform: { template: "messenger", ...(links ? { links } : {}) },
  chats: messenger.chats,
  cards: {
    fc: {
      title: "Fees waived",
      site: "Check Desk",
      article: {
        en: {
          headline: "The library's fees are waived",
          outlet: "Check Desk",
          date: "9 December 2026",
          body: text("The library said so."),
        },
      },
    },
  },
  scripts: {
    cousins: {
      group: { name: "Cousins" },
      cast: { m1: { name: "Priya" }, m2: { name: "Arjun" } },
      lines: [
        { at: 0.5, seat: "m1", text: "did you see this?" },
        { at: 1, seat: "m2", kind: "card", card: "fc", text: "checked it" },
      ],
    },
  },
});

/** The rows of one file of the export. */
async function exported(studyId: string, file: string) {
  const files = await exportStudy(t.db, studyId, { by: "a test" });
  return readCsv(files.get(file) ?? "");
}

test("forwarding to two chats is one row with both, and opening and cancelling the sheet are recorded", async () => {
  const launch = await launched(8, withCard());
  const { client, first } = await inTheChat(launch.code);
  const about = { stage: "round-1", messageId: first.messageId };
  client.sendRaw({ type: "forward-opened", ...about });
  // A double tap on Send is the same forward twice, with one client id: one row.
  const clientId = "double-tap";
  client.sendRaw({ type: "forward", ...about, clientId, chats: ["family", "office"] });
  client.sendRaw({ type: "forward", ...about, clientId, chats: ["family", "office"] });
  await client.waitForOther((m) => m.type === "forwarded" && m.messageId === first.messageId, 3000);
  client.sendRaw({ type: "forward-opened", ...about });
  client.sendRaw({ type: "forward-cancelled", ...about });
  await pause(500);
  const rows = await exported(launch.studyId, "forwards.csv");
  expect(rows.map((row) => [row.message_id, row.seat, row.chats])).toEqual([
    [first.messageId, "me", "family;office"],
  ]);
  const payloads = async (type: string) =>
    (await eventsOf(launch.launchId, type)).map((e) => e.payload);
  expect(await payloads("forward.opened")).toEqual([about, about]);
  expect(await payloads("forward.sent")).toEqual([{ ...about, chats: ["family", "office"] }]);
  expect(await payloads("forward.cancelled")).toEqual([about]);
});

test("a sixth chat, or one the study doesn't have, is refused, and nothing is kept", async () => {
  const launch = await launched(8, withCard());
  const { client, first } = await inTheChat(launch.code);
  const about = { stage: "round-1", messageId: first.messageId };
  const chats = ["a", "b", "c", "d", "e", "f"];
  client.sendRaw({ type: "forward", ...about, clientId: crypto.randomUUID(), chats });
  await client.waitForOther((m) => m.type === "error" && m.code === "bad-message", 3000);
  client.sendRaw({
    type: "forward",
    ...about,
    clientId: crypto.randomUUID(),
    chats: ["family", "nobody"],
  });
  await client.waitForOther((m) => m.type === "error" && m.code === "not-sent", 3000);
  expect(await exported(launch.studyId, "forwards.csv")).toEqual([]);
});

test("a card's article comes with the round, and its page is timed by the server and read to at most all of it", async () => {
  const launch = await launched(8, withCard());
  const { client } = await inTheChat(launch.code);
  expect(client.flow.view).toMatchObject({ kind: "activity", links: "article" });
  const [card] = await client.waitForItems(1, 3000, "m2");
  // The article comes in the card, with no key to say which card of the study it is.
  expect(card?.delivery.content?.card?.article).toMatchObject({
    headline: "The library's fees are waived",
    outlet: "Check Desk",
  });
  expect(JSON.stringify(card?.delivery.content)).not.toContain('"fc"');
  const about = { stage: "round-1", messageId: card?.delivery.messageId ?? "" };
  client.sendRaw({ type: "article-opened", ...about });
  await pause(400);
  // An app can say anything; more than all of it is all of it.
  client.sendRaw({ type: "article-closed", ...about, furthest: 1.7 });
  await pause(400);
  const [row] = await exported(launch.studyId, "articles.csv");
  expect(row).toMatchObject({ message_id: about.messageId, seat: "me", card: "fc", furthest: "1" });
  const open = new Date(row?.closed_at ?? "").getTime() - new Date(row?.opened_at ?? "").getTime();
  expect(open).toBeGreaterThan(300);
  expect(open).toBeLessThan(2000);
});

test("with links: notice, a card opens no article", async () => {
  const launch = await launched(8, withCard("notice"));
  const { client } = await inTheChat(launch.code);
  expect(client.flow.view).toMatchObject({ kind: "activity", links: "notice" });
  const [card] = await client.waitForItems(1, 3000, "m2");
  expect(card?.delivery.content?.card).toMatchObject({ title: "Fees waived", article: null });
  // An app that says it opened one anyway is refused, and nothing is kept.
  client.sendRaw({ type: "article-opened", stage: "round-1", messageId: card?.delivery.messageId });
  await client.waitForOther((m) => m.type === "error" && m.code === "not-sent", 3000);
  expect(await exported(launch.studyId, "articles.csv")).toEqual([]);
});

test("once the round's time is up, before the server has ended it, a message can't be acted on", async () => {
  const launch = await launched(8, withCard());
  const { client, first } = await inTheChat(launch.code);
  const [card] = await client.waitForItems(1, 3000, "m2");
  const [seat] = await t.db.execute<{ seat_id: string; world_id: string }>(sql`
    select p.seat_id, s.world_id from participants p join seats s on s.id = p.seat_id
    where p.launch_id = ${launch.launchId}`);
  if (!seat || !card) throw new Error("expected the person's seat and the card");
  const about = { stage: "round-1", messageId: first.messageId };
  const undo = new Error("undo");
  // In a transaction that's undone, so the sweep never sees the time up and can't end the round.
  await t.db
    .transaction(async (tx) => {
      await tx.execute(sql`
        update activity_runs set ends_at = clock_timestamp() - interval '1 second'
        where world_id = ${seat.world_id} and stage_key = 'round-1'`);
      const db = tx as unknown as typeof t.db;
      await expect(react(db, seat.seat_id, { ...about, emoji: "👍" })).rejects.toThrow(Closed);
      await expect(
        forwardMessage(db, seat.seat_id, { ...about, clientId: "late", chats: ["family"] }),
      ).rejects.toThrow(Closed);
      await expect(noteForwardSheet(db, seat.seat_id, { ...about, open: true })).rejects.toThrow(
        Closed,
      );
      await expect(
        openArticle(db, seat.seat_id, { stage: "round-1", messageId: card.delivery.messageId }),
      ).rejects.toThrow(Closed);
      throw undo;
    })
    .catch((error: unknown) => {
      if (error !== undo) throw error;
    });
});

test("once the round is over, a forward from a screen left open is refused and not logged", async () => {
  const launch = await launched(3, withCard());
  const { client, first } = await inTheChat(launch.code);
  await client.waitForStage("after", 6000);
  const about = { stage: "round-1", messageId: first.messageId };
  client.sendRaw({ type: "forward-opened", ...about });
  await client.waitForOther((m) => m.type === "error" && m.code === "closed", 3000);
  client.sendRaw({ type: "forward", ...about, clientId: crypto.randomUUID(), chats: ["family"] });
  await client.waitForOther((m) => m.type === "error" && m.code === "closed", 3000);
  expect(await exported(launch.studyId, "forwards.csv")).toEqual([]);
  expect(await eventsOf(launch.launchId, "forward.opened")).toEqual([]);
});

test("a quote says what kind of message it quotes, and a card's shows its title", async () => {
  const study = withCard();
  const cousins = study.scripts.cousins;
  const launch = await launched(8, {
    ...study,
    scripts: {
      cousins: {
        ...cousins,
        // The card has no words of its own, so a quote of it shows its title.
        lines: [
          ...cousins.lines.map((line) => ("card" in line ? { ...line, text: "" } : line)),
          { at: 1.5, seat: "m1", text: "good to know", reply: 1 },
          { at: 2, seat: "m2", text: "yes", reply: 2 },
        ],
      },
    },
  });
  const { client } = await inTheChat(launch.code);
  const items = await client.waitForItems(4, 5000);
  const quotes = items.map((item) => item.delivery.replyTo).filter(Boolean);
  expect(quotes).toEqual([
    expect.objectContaining({ fromSeat: "m2", kind: "card", text: "Fees waived" }),
    expect.objectContaining({ fromSeat: "m1", kind: "text", text: "good to know" }),
  ]);
});

test("a line waits for the one before it, even while another copy is slow to post it", async () => {
  const launch = await launched(10, {
    scripts: {
      cousins: {
        group: { name: "Cousins" },
        cast: { m1: { name: "Priya" }, m2: { name: "Arjun" } },
        lines: [
          { at: 2, seat: "m1", text: "did you see this?" },
          { at: 2.5, seat: "m2", text: "no way", reply: 0 },
        ],
      },
    },
  });
  const { client } = await arrive(one, launch.code);
  await client.waitForStage("consent", 5000);
  client.continueFrom("consent");
  await client.waitForStage("round-1", 5000);
  client.sendRaw({ type: "open-chat", stage: "round-1" });
  await client.waitForOther((m) => m.type === "flow" && m.view.kind === "activity", 3000);

  // Before it's due, a copy that's slow to post takes the first line.
  const ofLaunch = sql`seat_id in (select seat_id from participants
    where launch_id = ${launch.launchId})`;
  const [held] = await t.db.execute<{ id: string }>(sql`
    update script_lines set taken_at = clock_timestamp(), taken_by = 'a slow copy'
    where ${ofLaunch} and line = 0 and done_at is null returning id`);
  expect(held).toBeDefined();

  // The second line comes due, and waits.
  await pause(3500);
  expect(client.items.filter((item) => item.delivery.fromSeat !== "me")).toHaveLength(0);

  // The slow copy lets go: the first line, then the second, which quotes it.
  await t.db.execute(sql`update script_lines set taken_at = null, taken_by = null
    where ${ofLaunch} and line = 0`);
  const items = await client.waitForItems(2, 3000);
  expect(items.map((item) => item.delivery.text)).toEqual(["did you see this?", "no way"]);
  expect(items[1]?.delivery.replyTo).toMatchObject({ fromSeat: "m1", text: "did you see this?" });
});

test("a member's reaction due after the round has ended is closed, and never kept", async () => {
  const launch = await launched(20, {
    platform: { template: "messenger" },
    scripts: {
      cousins: {
        group: { name: "Cousins" },
        cast: { m1: { name: "Priya" }, m2: { name: "Arjun" } },
        lines: [
          { at: 0.5, seat: "m1", text: "did you see this?" },
          { at: 2.5, seat: "m2", react: { to: 0, with: "😂" } },
        ],
      },
    },
  });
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
  const [kept] = await t.db.execute<{ n: number }>(sql`
    select count(*)::int as n from reactions r
    join seats s on s.id = r.seat_id
    where s.world_id in (
      select ps.world_id from participants p join seats ps on ps.id = p.seat_id
      where p.launch_id = ${launch.launchId})`);
  expect(kept?.n).toBe(0);
});
