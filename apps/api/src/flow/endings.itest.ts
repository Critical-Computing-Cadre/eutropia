import { type Ending, endingsOf } from "@eutropia/core";
import { createWorld, events, importStudy, launchStudy, participants } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "../server.ts";
import {
  connect,
  connectWithSession,
  type EnteredBody,
  enterByStudy,
  enterWith,
  type TestClient,
} from "../test-client.ts";

const COMPLETE = "https://prolific.test/submissions/complete";

let t: TestDb;
let one: { url: string; close(): Promise<void> };
let two: { url: string; close(): Promise<void> };
const open: TestClient[] = [];
const said: string[] = [];
const codesUsed = new Set<string>();

async function startCopy() {
  const server = await startServer({
    port: 0,
    databaseUrl: t.url,
    sweepMs: 200,
    prolificCompleteUrl: COMPLETE,
  });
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
afterEach(() => {
  for (const client of open.splice(0)) client.close();
});
afterAll(async () => {
  await one.close();
  await two.close();
  await t.close();
});

const text = (words: string) => [{ kind: "paragraph", spans: [{ text: words }] }];

interface Options {
  recruit?:
    | { from: "prolific"; codes?: "each" | "one" }
    | { from: "link"; links: Partial<Record<Ending, string>> }
    | null;
  declinedPage?: boolean;
  decline?: boolean;
}

/** Consent with a way to decline, a one-second chat, and the end. Imported, not launched. */
async function imported(options: Options = {}) {
  const recruit = options.recruit === undefined ? { from: "prolific" } : options.recruit;
  const checked = parseStudy({
    name: `short-${crypto.randomUUID()}`,
    title: "A short study",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    ...(recruit ? { recruit } : {}),
    flow: [
      {
        key: "consent",
        step: "page",
        blocks: text("Do you agree?"),
        button: "I agree",
        ...(options.decline === false ? {} : { decline: "I don't agree" }),
      },
      // Consent is given alone. People are matched after it.
      { key: "lobby", step: "lobby" },
      { key: "chat", step: "activity", channel: "main", seconds: 1, start: "together" },
      { key: "done", step: "end", blocks: text("Thank you.") },
    ],
    ...(options.declinedPage === false || options.decline === false
      ? {}
      : { endings: { declined: { blocks: text("You said no.") } } }),
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  return { ...version, study: checked.study };
}

async function launched(options: Options = {}) {
  const version = await imported(options);
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  for (const code of Object.values(launch.codes)) codesUsed.add(code);
  return { ...version, ...launch };
}

const pid = () => `pid-${crypto.randomUUID()}`;

/** Enters by the study's link and connects. Keeps what entering answered, to look through. */
async function arrive(copy: { url: string }, code: string, id = pid()) {
  const entered = await enterByStudy(copy.url, code, undefined, { pid: id });
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  const body = entered.body as EnteredBody;
  const client = await connectWithSession(copy.url, body.session);
  open.push(client);
  return { client, id, session: body.session, entering: JSON.stringify(entered.body) };
}

/** Two people, both agreed, through the chat to the end. */
async function finishTogether(l: { code: string }) {
  const a = await arrive(one, l.code);
  const b = await arrive(two, l.code);
  a.client.continueFrom("consent");
  b.client.continueFrom("consent");
  await a.client.waitForStage("done", 5000);
  await b.client.waitForStage("done", 5000);
  return [a, b] as const;
}

const person = async (id: string) => {
  const [found] = await t.db.select().from(participants).where(eq(participants.externalId, id));
  if (!found) throw new Error("expected a participant");
  return found;
};

const endedEvents = async (participantId: string) =>
  (await t.db.select().from(events).where(eq(events.type, "session.ended")))
    .map((event) => event.payload as { participantId: string; ending: Ending })
    .filter((payload) => payload.participantId === participantId);

test("two people who finish are each given the launch's code for finishing", async () => {
  const l = await launched();
  expect(endingsOf(l.study)).toContain("declined");
  const both = await finishTogether(l);
  for (const { client, id } of both) {
    expect(client.flow.view).toMatchObject({
      kind: "end",
      key: "done",
      ending: "finished",
      blocks: text("Thank you."),
      completion: { code: l.codes.finished, url: `${COMPLETE}?cc=${l.codes.finished}` },
      returnSubmission: false,
    });
    const saved = await person(id);
    expect(saved.ending).toBe("finished");
    expect(saved.endedAt).toBeInstanceOf(Date);
    expect(await endedEvents(saved.id)).toEqual([{ participantId: saved.id, ending: "finished" }]);
  }
});

test("no code reaches anyone before their session has ended", async () => {
  const l = await launched();
  const both = await finishTogether(l);
  const codes = Object.values(l.codes);
  expect(codes).toHaveLength(6);
  for (const { client, entering } of both) {
    for (const code of codes) expect(entering).not.toContain(code);
    const firstEnd = client.frames.findIndex((frame) => frame.includes('"kind":"end"'));
    expect(firstEnd).toBeGreaterThan(0);
    const before = client.frames.slice(0, firstEnd).join("\n");
    for (const code of codes) expect(before).not.toContain(code);
    // And after it, only their own ending's code.
    expect(client.frames.join("\n")).not.toContain(l.codes.declined);
  }
});

test("someone who declines is shown the study's page for it, with the code for declining", async () => {
  const l = await launched();
  const a = await arrive(one, l.code);
  expect(a.client.flow.view).toMatchObject({ kind: "page", decline: "I don't agree" });
  a.client.decline("consent");
  const flow = await vi.waitFor(() => {
    if (a.client.flow.view.kind !== "end") throw new Error("not ended yet");
    return a.client.flow;
  });
  expect(flow.view).toMatchObject({
    kind: "end",
    ending: "declined",
    blocks: text("You said no."),
    completion: { code: l.codes.declined, url: `${COMPLETE}?cc=${l.codes.declined}` },
    returnSubmission: false,
  });
  expect(a.client.frames.join("\n")).not.toContain(l.codes.finished);
  const saved = await person(a.id);
  expect(saved.ending).toBe("declined");
  expect(await endedEvents(saved.id)).toEqual([{ participantId: saved.id, ending: "declined" }]);
  // They stay where they were, and never reach the lobby: declining isn't a step forward.
  expect(saved).toMatchObject({ stageKey: "consent", seatId: null, waitingSince: null });
});

async function declined(l: { code: string }) {
  const a = await arrive(one, l.code);
  a.client.decline("consent");
  await vi.waitFor(() => {
    if (a.client.flow.view.kind !== "end") throw new Error("not ended yet");
  });
  return a;
}

test("with one code for the study, someone who declines is asked to return the submission", async () => {
  const l = await launched({ recruit: { from: "prolific", codes: "one" } });
  expect(Object.keys(l.codes)).toEqual(["finished"]);
  const a = await declined(l);
  expect(a.client.flow.view).toMatchObject({
    ending: "declined",
    completion: null,
    returnSubmission: true,
  });
  expect(a.client.frames.join("\n")).not.toContain(l.codes.finished);
});

test("a study with no page for declining shows one plain line", async () => {
  const l = await launched({ declinedPage: false });
  const a = await declined(l);
  expect(a.client.flow.view).toMatchObject({
    ending: "declined",
    blocks: text("You chose not to take part."),
  });
});

test("declining and continuing at the same moment do one or the other, never both", async () => {
  const l = await launched();
  let declines = 0;
  for (let round = 0; round < 20; round++) {
    const id = pid();
    // One person in two browsers, one on each copy of the server.
    const here = await arrive(one, l.code, id);
    const there = await arrive(two, l.code, id);
    here.client.decline("consent");
    there.client.continueFrom("consent");
    await vi.waitFor(() => {
      for (const { client } of [here, there]) {
        if (client.flow.view.key === "consent" && client.flow.view.kind === "page") {
          throw new Error("nothing has happened yet");
        }
      }
    });
    const saved = await person(id);
    const ended = await endedEvents(saved.id);
    if (saved.ending === "declined") {
      declines += 1;
      expect(saved.stageKey).toBe("consent");
      expect(ended).toHaveLength(1);
      expect(here.client.flow.view.kind).toBe("end");
      expect(there.client.flow.view.kind).toBe("end");
    } else {
      expect(saved.ending).toBeNull();
      expect(saved.stageKey).toBe("lobby");
      expect(ended).toHaveLength(0);
    }
    here.client.close();
    there.client.close();
  }
  expect(declines).toBeGreaterThan(0);
});

test("someone whose session has ended can't continue, answer, decline again, or send a message", async () => {
  const l = await launched();
  const a = await declined(l);
  const saved = await person(a.id);
  const errors = () =>
    a.client.others.filter((message) => message.type === "error").map((message) => message.code);

  a.client.continueFrom("consent");
  a.client.decline("consent");
  a.client.answer("consent", {});
  a.client.sendRaw({ type: "send", channel: "main", clientId: "after-the-end", text: "hello?" });
  // Only the message is answered. The rest are second presses of a button that has already
  // worked: saying they failed would put "That didn't go through" over someone's code.
  await vi.waitFor(() => expect(errors()).toContain("closed"));
  expect(errors()).toEqual(["closed"]);

  expect((await person(a.id)).stageKey).toBe("consent");
  expect(await endedEvents(saved.id)).toHaveLength(1);
  expect((await person(a.id)).endedAt).toEqual(saved.endedAt);
});

test("a second press of the button that ended the session isn't called a failure", async () => {
  const l = await launched();
  const a = await arrive(one, l.code);
  a.client.decline("consent");
  a.client.decline("consent");
  await vi.waitFor(() => expect(a.client.flow.view.kind).toBe("end"));
  // Something after both presses, so there's an answer to wait for.
  a.client.sendRaw({ type: "send", channel: "main", clientId: "marker", text: "hello?" });
  const errors = () =>
    a.client.others.filter((message) => message.type === "error").map((message) => message.code);
  await vi.waitFor(() => expect(errors()).toContain("closed"));
  expect(errors()).toEqual(["closed"]);
  expect(await endedEvents((await person(a.id)).id)).toHaveLength(1);
});

test("someone who finished can't decline afterwards", async () => {
  const l = await launched();
  const [a] = await finishTogether(l);
  a.client.decline("consent");
  a.client.decline("done");
  a.client.sendRaw({ type: "send", channel: "main", clientId: "marker", text: "hello?" });
  const errors = () =>
    a.client.others.filter((message) => message.type === "error").map((message) => message.code);
  await vi.waitFor(() => expect(errors()).toContain("closed"));
  expect(errors()).toEqual(["closed"]);
  const saved = await person(a.id);
  expect(saved.ending).toBe("finished");
  expect(await endedEvents(saved.id)).toHaveLength(1);
});

test("coming back after the end shows the same ending and the same code", async () => {
  const l = await launched();
  const a = await declined(l);
  // The same connection again, and then a new browser with only the id.
  const again = await connectWithSession(two.url, a.session);
  open.push(again);
  const fresh = await arrive(two, l.code, a.id);
  for (const client of [again, fresh.client]) {
    expect(client.flow.view).toMatchObject({
      kind: "end",
      ending: "declined",
      completion: { code: l.codes.declined },
    });
  }
  expect(fresh.entering).not.toContain(l.codes.declined);
});

test("declining a page that has no decline button changes nothing", async () => {
  const l = await launched({ decline: false });
  const a = await arrive(one, l.code);
  expect(a.client.flow.view).toMatchObject({ kind: "page", decline: null });
  a.client.decline("consent");
  await vi.waitFor(() =>
    expect(a.client.others.filter((message) => message.type === "error")).toHaveLength(1),
  );
  expect((await person(a.id)).ending).toBeNull();
  expect(a.client.flow.view.kind).toBe("page");
});

test("a study that doesn't recruit ends with no code, and so does a world made for testing", async () => {
  const l = await launched({ recruit: null });
  const first = await enterByStudy(one.url, l.code);
  const second = await enterByStudy(two.url, l.code);
  const clients = [];
  for (const [copy, entered] of [
    [one, first],
    [two, second],
  ] as const) {
    const client = await connectWithSession(copy.url, (entered.body as EnteredBody).session);
    open.push(client);
    clients.push(client);
  }
  for (const client of clients) client.continueFrom("consent");
  for (const client of clients) {
    await client.waitForStage("done", 5000);
    expect(client.flow.view).toMatchObject({
      ending: "finished",
      completion: null,
      returnSubmission: false,
    });
  }

  // A Prolific study's world, reached by its seats' own links: nobody came from Prolific.
  const version = await imported();
  const world = await createWorld(t.db, version.versionId);
  const testers: TestClient[] = [];
  for (const seat of world.seats) {
    const client = await connect(one.url, seat.token);
    open.push(client);
    testers.push(client);
  }
  testers[0]?.decline("consent");
  await vi.waitFor(() => expect(testers[0]?.flow.view.kind).toBe("end"));
  expect(testers[0]?.flow.view).toMatchObject({
    ending: "declined",
    completion: null,
    returnSubmission: false,
  });
  // The other tester, in the other seat, is where they were.
  expect(testers[1]?.flow.view.kind).toBe("page");
  const [ended] = await t.db
    .select()
    .from(participants)
    .where(
      and(
        eq(participants.ending, "declined"),
        eq(participants.seatId, world.seats[0]?.seatId ?? ""),
      ),
    );
  expect(ended).toBeDefined();
});

test("none of the launches' codes is in what the server logged, or in the event log", async () => {
  expect(codesUsed.size).toBeGreaterThan(8);
  const logged = `${said.join("\n")}\n${JSON.stringify(await t.db.select().from(events))}`;
  for (const code of codesUsed) expect(logged).not.toContain(code);
});

// A panel's return links (ADR 40).
const PANEL = "https://panel.example";
const LINKS = { finished: `${PANEL}/complete?uid={id}`, declined: `${PANEL}/screenout?uid={id}` };

/** Enters a link study with a panel's id, and connects. */
async function arriveByLink(copy: { url: string }, code: string, id = pid()) {
  const entered = await enterWith(copy, { study: code, link: { id } });
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  const client = await connectWithSession(copy.url, (entered.body as EnteredBody).session);
  open.push(client);
  return { client, id };
}

test("in a link study, finishing goes back to the panel's link for it, with no code", async () => {
  const l = await launched({ recruit: { from: "link", links: LINKS } });
  expect(l.codes).toEqual({});
  const a = await arriveByLink(one, l.code);
  const b = await arriveByLink(two, l.code);
  a.client.continueFrom("consent");
  b.client.continueFrom("consent");
  await a.client.waitForStage("done", 5000);
  expect(a.client.flow.view).toMatchObject({
    kind: "end",
    ending: "finished",
    completion: { code: null, url: `${PANEL}/complete?uid=${a.id}` },
    returnSubmission: false,
  });
});

test("in a link study, declining goes to the declined link, and the id is encoded once", async () => {
  const l = await launched({ recruit: { from: "link", links: LINKS } });
  const a = await arriveByLink(one, l.code, "a&b=c+d");
  a.client.decline("consent");
  await vi.waitFor(() => {
    if (a.client.flow.view.kind !== "end") throw new Error("not ended yet");
  });
  expect(a.client.flow.view).toMatchObject({
    ending: "declined",
    completion: { code: null, url: `${PANEL}/screenout?uid=a%26b%3Dc%2Bd` },
  });
  // Asked again, the same link, and the ending isn't recorded twice.
  const again = await arriveByLink(two, l.code, "a&b=c+d");
  expect(again.client.flow.view).toMatchObject({
    completion: { url: `${PANEL}/screenout?uid=a%26b%3Dc%2Bd` },
  });
  const saved = await person("a&b=c+d");
  expect(await endedEvents(saved.id)).toHaveLength(1);
});

test("in a link study, an ending with no link has no button and no word about a submission", async () => {
  const l = await launched({ recruit: { from: "link", links: { finished: LINKS.finished } } });
  const a = await arriveByLink(one, l.code);
  a.client.decline("consent");
  await vi.waitFor(() => {
    if (a.client.flow.view.kind !== "end") throw new Error("not ended yet");
  });
  expect(a.client.flow.view).toMatchObject({
    ending: "declined",
    completion: null,
    returnSubmission: false,
  });
});
