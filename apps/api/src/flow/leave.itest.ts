import { events, importStudy, launchStudy, listReports, participants, reports } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "../server.ts";
import {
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

async function launched(options: { others?: "end" | "continue"; seconds?: number } = {}) {
  const checked = parseStudy({
    name: `leave-${crypto.randomUUID()}`,
    title: "A study people can leave",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    recruit: { from: "prolific" },
    dropout: { others: options.others ?? "end" },
    flow: [
      { key: "consent", step: "page", blocks: text("Agree?") },
      { key: "lobby", step: "lobby" },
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
    endings: { left: { blocks: text("You left.") } },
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
  const client = await connectWithSession(copy.url, (entered.body as EnteredBody).session);
  open.push(client);
  return { client, id };
}

async function pair(l: { code: string }) {
  const a = await arrive(one, l.code);
  const b = await arrive(two, l.code);
  // One after the other, so it's known who reached the lobby first.
  a.client.continueFrom("consent");
  await a.client.waitForStage("lobby", 2000);
  b.client.continueFrom("consent");
  await vi.waitFor(() => expect([a.client.seat, b.client.seat]).toEqual(["a", "b"]));
  await vi.waitFor(() => expect(b.client.flow.view.kind).toBe("activity"));
  return { a, b };
}

const person = async (id: string) => {
  const [found] = await t.db.select().from(participants).where(eq(participants.externalId, id));
  if (!found) throw new Error("expected a participant");
  return found;
};
const ended = (client: TestClient) =>
  vi.waitFor(() => {
    if (client.flow.view.kind !== "end") throw new Error("not ended yet");
    return client.flow.view;
  });
const leave = (client: TestClient) => client.sendRaw({ type: "leave" });
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

test("someone can leave before they have a partner, on a page or in the lobby", async () => {
  const l = await launched();
  const onPage = await arrive(one, l.code);
  leave(onPage.client);
  expect(await ended(onPage.client)).toMatchObject({
    ending: "left",
    blocks: text("You left."),
    completion: { code: l.codes.left },
  });
  expect(await person(onPage.id)).toMatchObject({ ending: "left", seatId: null });

  const inLobby = await arrive(two, l.code);
  inLobby.client.continueFrom("consent");
  await inLobby.client.waitForStage("lobby", 2000);
  leave(inLobby.client);
  await ended(inLobby.client);
  expect(await person(inLobby.id)).toMatchObject({ ending: "left", waitingSince: null });
  // Whoever comes next isn't matched with someone who left.
  const next = await arrive(one, l.code);
  next.client.continueFrom("consent");
  await settle();
  expect(next.client.seat).toBeNull();
});

test("leaving in the chat ends it for the partner at once, with no time to come back", async () => {
  const l = await launched();
  const { a, b } = await pair(l);
  leave(a.client);
  expect(await ended(a.client)).toMatchObject({
    ending: "left",
    completion: { code: l.codes.left },
  });
  expect(await ended(b.client)).toMatchObject({
    ending: "partner-left",
    completion: { code: l.codes["partner-left"] },
  });
  expect((await person(a.id)).ending).toBe("left");
  expect((await person(b.id)).ending).toBe("partner-left");
  // Neither is shown the other's code.
  expect(a.client.frames.join("\n")).not.toContain(l.codes["partner-left"]);
  expect(b.client.frames.join("\n")).not.toContain(l.codes.left);
});

test("where the study says carry on, the partner of someone who leaves is told and stays", async () => {
  const l = await launched({ others: "continue" });
  const { a, b } = await pair(l);
  leave(a.client);
  await ended(a.client);
  await vi.waitFor(() => expect(b.client.flow.partner).toEqual({ state: "gone" }));
  expect(b.client.flow.view.kind).toBe("activity");
  expect((await person(b.id)).ending).toBeNull();
});

test("leaving after the chat has ended changes nothing for the partner", async () => {
  const l = await launched({ seconds: 1 });
  const { a, b } = await pair(l);
  await a.client.waitForStage("after", 5000);
  await b.client.waitForStage("after", 5000);
  leave(a.client);
  await ended(a.client);
  await settle();
  expect((await person(b.id)).ending).toBeNull();
  expect(b.client.flow.partner).toEqual({ state: "here" });
  b.client.answer("after", { how: "fine" });
  await b.client.waitForStage("done", 2000);
});

test("leaving twice, or after the end, is one ending", async () => {
  const l = await launched();
  const a = await arrive(one, l.code);
  leave(a.client);
  leave(a.client);
  await ended(a.client);
  leave(a.client);
  await settle();
  const saved = await person(a.id);
  const logged = (await t.db.select().from(events).where(eq(events.type, "session.ended"))).filter(
    (event) => event.participantId === saved.id,
  );
  expect(logged).toHaveLength(1);
  expect(a.client.others.filter((message) => message.type === "error")).toEqual([]);
});

const report = (client: TestClient, words: string, clientId: string = crypto.randomUUID()) =>
  client.sendRaw({ type: "report", clientId, text: words });

test("a report is kept with where the person was, and its words stay out of the log", async () => {
  const l = await launched();
  const { a, b } = await pair(l);
  report(a.client, "My partner's messages stopped arriving.", "report-1");
  await a.client.waitForOther(
    (message) => message.type === "reported" && message.clientId === "report-1",
    2000,
  );
  const saved = await person(a.id);
  const kept = await t.db.select().from(reports).where(eq(reports.participantId, saved.id));
  expect(kept).toMatchObject([
    {
      launchId: l.launchId,
      seatId: saved.seatId,
      stageKey: "chat",
      text: "My partner's messages stopped arriving.",
    },
  ]);
  expect(kept[0]?.worldId).not.toBeNull();
  const logged = await t.db.select().from(events).where(eq(events.type, "problem.reported"));
  expect(logged.some((event) => event.participantId === saved.id)).toBe(true);
  expect(JSON.stringify(logged)).not.toContain("stopped arriving");
  // It doesn't end anything, and the partner hears nothing of it.
  expect(a.client.flow.view.kind).toBe("activity");
  expect(b.client.frames.join("\n")).not.toContain("stopped arriving");
  expect(b.client.others.some((message) => message.type === "reported")).toBe(false);

  const listed = await listReports(t.db, l.studyId);
  expect(listed).toMatchObject([{ externalId: a.id, stageKey: "chat", seat: "a" }]);
});

test("a report that's broken, too long, or one too many is refused", async () => {
  const l = await launched();
  const a = await arrive(one, l.code);
  const errors = () => a.client.others.filter((message) => message.type === "error");
  report(a.client, "a\u0000b");
  report(a.client, "x".repeat(2001));
  await vi.waitFor(() => expect(errors()).toHaveLength(2));
  for (let count = 0; count < 10; count++) report(a.client, `Problem ${count}`);
  await vi.waitFor(() =>
    expect(a.client.others.filter((message) => message.type === "reported")).toHaveLength(10),
  );
  report(a.client, "An eleventh");
  await vi.waitFor(() => expect(errors()).toHaveLength(3));
  expect(errors().at(-1)).toMatchObject({ code: "failed" });
  const saved = await person(a.id);
  expect(await t.db.$count(reports, eq(reports.participantId, saved.id))).toBe(10);
  // Before a seat, a report has a stage and no seat.
  const [first] = await t.db.select().from(reports).where(eq(reports.participantId, saved.id));
  expect(first).toMatchObject({ seatId: null, worldId: null, stageKey: "consent" });
});

test("a report can be sent with no words, for the one-press report of a partner", async () => {
  const l = await launched();
  const a = await arrive(one, l.code);
  report(a.client, "", "no-words");
  await a.client.waitForOther(
    (message) => message.type === "reported" && message.clientId === "no-words",
    2000,
  );
  const saved = await person(a.id);
  const [kept] = await t.db.select().from(reports).where(eq(reports.participantId, saved.id));
  expect(kept?.text).toBe("");
});

test("someone whose part is over can still report a problem", async () => {
  const l = await launched();
  const a = await arrive(one, l.code);
  leave(a.client);
  await ended(a.client);
  report(a.client, "I pressed Leave by mistake.", "after-the-end");
  await a.client.waitForOther((message) => message.type === "reported", 2000);
  const saved = await person(a.id);
  expect(await t.db.$count(reports, eq(reports.participantId, saved.id))).toBe(1);
});
