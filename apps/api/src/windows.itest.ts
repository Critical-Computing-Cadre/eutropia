import type { ServerMessage } from "@eutropia/core";
import { importStudy, launchStudy, messages, participants, windows } from "@eutropia/db";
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
const open: TestClient[] = [];

async function startCopy(): Promise<Copy> {
  const server = await startServer({ port: 0, databaseUrl: t.url, sweepMs: 100 });
  return { url: `http://127.0.0.1:${server.port}`, close: server.close };
}

beforeAll(async () => {
  t = await withTestDb();
  one = await startCopy();
});
afterEach(() => {
  for (const client of open.splice(0)) client.close();
});
afterAll(async () => {
  await one.close();
  await t.close();
});

const text = (words: string) => [{ kind: "paragraph", spans: [{ text: words }] }];

/**
 * One person and two scripted members. Priya asks at 2 seconds, which opens a 3-second window
 * with two quick replies; Arjun signs off half a second after it closes.
 */
async function launched() {
  const checked = parseStudy({
    name: `windows-${crypto.randomUUID()}`,
    title: "A question in the group",
    seats: [{ key: "me" }, { key: "m1", scripted: true }, { key: "m2", scripted: true }],
    channels: [{ key: "main" }],
    scripts: {
      cousins: {
        group: { name: "Cousins" },
        cast: { m1: { name: "Priya" }, m2: { name: "Arjun" } },
        lines: [
          { at: 1, seat: "m1", text: "did you see this?" },
          {
            at: 2,
            seat: "m1",
            text: "should I send it on?",
            window: {
              seconds: 3,
              quick: [
                { key: "dont", text: "Don't send it" },
                { key: "check", text: "Check it first" },
              ],
            },
          },
          { after: "window", at: 0.5, seat: "m2", text: "ok gotta go" },
        ],
      },
    },
    flow: [
      { key: "consent", step: "page", blocks: text("Do you agree?") },
      {
        key: "round",
        step: "rounds",
        channel: "main",
        seconds: 9,
        start: "first",
        count: 1,
        script: "cousins",
      },
      { key: "debrief", step: "page", blocks: text("They were scripted.") },
      { key: "done", step: "end", blocks: text("Thanks.") },
    ],
    tellings: { debrief: "debrief" },
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  return { ...version, ...launch };
}

/** A person arrives, agrees, and opens the group. */
async function inTheRound(copy: Copy = one) {
  const launch = await launched();
  const entered = await enterByStudy(copy.url, launch.code);
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  const session = (entered.body as EnteredBody).session;
  const client = await connectWithSession(copy.url, session);
  open.push(client);
  await client.waitForStage("consent", 5000);
  client.continueFrom("consent");
  await client.waitForStage("round-1", 5000);
  client.sendRaw({ type: "open-chat", stage: "round-1" });
  return { launch, client, session };
}

type Quick = { key: string; text: string }[];
const quickIn = (message: ServerMessage): Quick | null =>
  message.type === "flow" && message.view.kind === "activity" ? message.view.quick : null;

/** Waits until the app is told to show these quick replies. */
async function quickShown(client: TestClient, keys: string[], withinMs = 5000) {
  const since = client.others.length;
  const now = () => (client.flow.view.kind === "activity" ? client.flow.view.quick : null);
  const same = (quick: Quick | null) =>
    JSON.stringify(quick?.map((q) => q.key)) === JSON.stringify(keys);
  if (same(now())) return now();
  await client.waitForOther((m) => client.others.indexOf(m) >= since && same(quickIn(m)), withinMs);
  return now();
}

async function windowOf(launchId: string) {
  const [found] = await t.db
    .select({
      how: windows.how,
      quickKey: windows.quickKey,
      messageId: windows.messageId,
      outcome: windows.outcome,
      openedAt: windows.openedAt,
      closesAt: windows.closesAt,
      answeredAt: windows.answeredAt,
      closedAt: windows.closedAt,
    })
    .from(windows)
    .innerJoin(participants, eq(participants.seatId, windows.seatId))
    .where(eq(participants.launchId, launchId));
  return found;
}

async function eventsOf(launchId: string) {
  return t.db.execute<{ type: string; payload: Record<string, unknown> }>(sql`
    select e.type, e.payload from events e
    where e.type like 'window.%' and e.world_id = (select s.world_id from seats s
      join participants p on p.seat_id = s.id where p.launch_id = ${launchId} limit 1)
    order by e.id`);
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a tap answers the window with the script's words, and a second tap is refused", async () => {
  const { launch, client } = await inTheRound();
  const shown = await quickShown(client, ["dont", "check"]);
  expect(shown).toEqual([
    { key: "dont", text: "Don't send it" },
    { key: "check", text: "Check it first" },
  ]);

  // The app sends only a key. Words of its own are refused.
  client.sendRaw({ type: "quick", stage: "round-1", key: "dont", text: "Send it to everyone" });
  await client.waitForOther((m) => m.type === "error" && m.code === "bad-message", 3000);

  client.sendRaw({ type: "quick", stage: "round-1", key: "dont" });
  const [mine] = await client.waitForItems(1, 3000, "me");
  expect(mine?.delivery.text).toBe("Don't send it");
  // The buttons go away once it's answered.
  await quickShown(client, []);

  const errors = client.others.filter((m) => m.type === "error").length;
  client.sendRaw({ type: "quick", stage: "round-1", key: "check" });
  await client.waitForOther(
    (m) => m.type === "error" && m.code === "not-sent" && client.others.indexOf(m) >= errors,
    3000,
  );
  // A key the script doesn't have is refused too.
  client.sendRaw({ type: "quick", stage: "round-1", key: "nope" });
  await pause(500);
  expect(client.items.filter((item) => item.delivery.fromSeat === "me")).toHaveLength(1);

  // The sign-off comes after the window closes, whatever the person did.
  const arjun = await client.waitForItems(1, 6000, "m2");
  const window = await windowOf(launch.launchId);
  expect(window).toMatchObject({
    how: "quick",
    quickKey: "dont",
    messageId: mine?.delivery.messageId,
    outcome: "answered",
  });
  expect(new Date(arjun[0]?.delivery.sentAt ?? 0).getTime()).toBeGreaterThanOrEqual(
    window?.closesAt.getTime() ?? Number.POSITIVE_INFINITY,
  );

  const logged = await eventsOf(launch.launchId);
  expect(logged.map((e) => e.type)).toEqual(["window.opened", "window.answered", "window.closed"]);
  expect(logged[1]?.payload).toMatchObject({ how: "quick", key: "dont" });
  expect(logged[2]?.payload).toMatchObject({ outcome: "answered" });
  // No words in any of them.
  expect(JSON.stringify(logged)).not.toContain("Don't send it");
});

test("a typed message answers the window, but one sent before it opened doesn't", async () => {
  const { launch, client } = await inTheRound();
  await client.waitForItems(1, 4000, "m1");
  const early = await client.send("what is it?", undefined, "round-1");
  await quickShown(client, ["dont", "check"]);
  const answer = await client.send("no, don't", undefined, "round-1");
  await quickShown(client, []);
  // Anything after the first answer is still a message, and changes nothing.
  await client.send("really, don't", undefined, "round-1");
  await client.waitForItems(1, 6000, "m2");
  await pause(300);

  const window = await windowOf(launch.launchId);
  expect(window).toMatchObject({ how: "typed", quickKey: null, outcome: "answered" });
  expect(window?.messageId).toBe(answer.messageId);
  expect(window?.messageId).not.toBe(early.messageId);
  const logged = await eventsOf(launch.launchId);
  expect(logged[1]?.payload).toMatchObject({
    how: "typed",
    key: null,
    messageId: answer.messageId,
  });

  // The export has the window, with how long the answer took.
  const files = await exportStudy(t.db, launch.studyId, { by: "a test" });
  const rows = readCsv(files.get("windows.csv") ?? "");
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    stage: "round-1",
    line: "1",
    how: "typed",
    quick_key: "",
    message_id: answer.messageId,
    outcome: "answered",
  });
  expect(Number(rows[0]?.answer_ms)).toBeGreaterThan(0);
});

test("a window nobody answers closes as missed, and the sign-off still comes after it", async () => {
  const { launch, client } = await inTheRound();
  await quickShown(client, ["dont", "check"]);
  const [arjun] = await client.waitForItems(1, 7000, "m2");
  await quickShown(client, []);
  await pause(300);
  const window = await windowOf(launch.launchId);
  expect(window).toMatchObject({ how: null, messageId: null, outcome: "missed" });
  expect(window?.answeredAt).toBeNull();
  expect(new Date(arjun?.delivery.sentAt ?? 0).getTime()).toBeGreaterThanOrEqual(
    window?.closesAt.getTime() ?? Number.POSITIVE_INFINITY,
  );
  // It was open as long as the script says, from the moment its line arrived.
  const length = (window?.closesAt.getTime() ?? 0) - (window?.openedAt.getTime() ?? 0);
  expect(length).toBeGreaterThan(2500);
  expect(length).toBeLessThanOrEqual(3000);
  const logged = await eventsOf(launch.launchId);
  expect(logged.map((e) => [e.type, e.payload.outcome ?? null])).toEqual([
    ["window.opened", null],
    ["window.closed", "missed"],
  ]);
  // Tapping after it closed posts nothing.
  client.sendRaw({ type: "quick", stage: "round-1", key: "dont" });
  await client.waitForOther((m) => m.type === "error" && m.code === "not-sent", 3000);
  const [posted] = await t.db.execute<{ n: number }>(sql`
    select count(*)::int as n from messages m join participants p on p.seat_id = m.from_seat_id
    where p.launch_id = ${launch.launchId} and not p.scripted`);
  expect(posted?.n).toBe(0);
});

test("a window opened by a copy that then goes is answered and closed by another", async () => {
  const three = await startCopy();
  const { launch, client, session } = await inTheRound(three);
  await quickShown(client, ["dont", "check"]);
  await three.close();

  const back = await connectWithSession(one.url, session);
  open.push(back);
  await quickShown(back, ["dont", "check"]);
  back.sendRaw({ type: "quick", stage: "round-1", key: "check" });
  await back.waitForItems(1, 6000, "m2");
  await pause(300);
  const window = await windowOf(launch.launchId);
  expect(window).toMatchObject({ how: "quick", quickKey: "check", outcome: "answered" });
  const [answer] = await t.db
    .select({ text: messages.text })
    .from(messages)
    .where(eq(messages.id, window?.messageId ?? crypto.randomUUID()));
  expect(answer?.text).toBe("Check it first");
});
