import { importStudy, launchStudy, participants, replacements, worlds } from "@eutropia/db";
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

let t: TestDb;
let server: { url: string; close(): Promise<void> };
const open: TestClient[] = [];

beforeAll(async () => {
  t = await withTestDb();
  const started = await startServer({
    port: 0,
    databaseUrl: t.url,
    sweepMs: 200,
    refreshMs: 300,
  });
  server = { url: `http://127.0.0.1:${started.port}`, close: started.close };
});
afterEach(() => {
  for (const client of open.splice(0)) client.close();
});
afterAll(async () => {
  await server.close();
  await t.close();
});

const text = (words: string) => [{ kind: "paragraph", spans: [{ text: words }] }];

interface Options {
  /** The study's limit on being away outside a chat. */
  awaySeconds?: number;
  /** The stages replacing a world needs answered. */
  complete?: string[];
  /** A link out, straight after the chat. */
  link?: boolean;
}

/** A study with a short chat, then last questions, then a held stage and the end. */
async function launched(options: Options = {}) {
  const checked = parseStudy({
    name: `away-limit-${crypto.randomUUID()}`,
    title: "A study people can be away from too long",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    recruit: { from: "prolific" },
    dropout: {
      graceSeconds: 5,
      others: "end",
      ...(options.awaySeconds ? { awaySeconds: options.awaySeconds } : {}),
    },
    replace: { complete: options.complete ?? ["end-survey"] },
    flow: [
      { key: "lobby", step: "lobby", waitSeconds: 10 },
      { key: "chat", step: "activity", channel: "main", seconds: 1, start: "together" },
      ...(options.link
        ? [{ key: "out", step: "link", blocks: [], url: "https://example.org/s?seat={seat}" }]
        : []),
      {
        key: "end-survey",
        step: "questions",
        title: "Last questions",
        questions: [{ key: "how", kind: "text", text: "How was it?" }],
      },
      { key: "back", step: "held", title: "From your partner", empty: "Nothing was held." },
      { key: "done", step: "end", blocks: text("Thank you.") },
    ],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  return { ...version, ...launch };
}

async function arrive(code: string) {
  const id = `pid-${crypto.randomUUID()}`;
  const entered = await enterByStudy(server.url, code, undefined, { pid: id });
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  const { session } = entered.body as EnteredBody;
  const client = await connectWithSession(server.url, session);
  open.push(client);
  return { client, id, session };
}

/** Two people, both past the chat and on the stage asked for. */
async function pairAt(l: { code: string }, stage: string) {
  const a = await arrive(l.code);
  const b = await arrive(l.code);
  await a.client.waitForStage(stage, 8000);
  await b.client.waitForStage(stage, 8000);
  return { a, b };
}

const person = async (id: string) => {
  const [found] = await t.db.select().from(participants).where(eq(participants.externalId, id));
  if (!found) throw new Error("expected a participant");
  return found;
};

async function awayFor(id: string, seconds: number) {
  await vi.waitFor(async () => expect((await person(id)).awaySince).toBeInstanceOf(Date));
  await t.db
    .update(participants)
    .set({ awaySince: sql`clock_timestamp() - ${`${seconds} seconds`}::interval` })
    .where(and(eq(participants.externalId, id), isNotNull(participants.awaySince)));
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 900));

const replacementsOf = async (launchId: string) =>
  (
    await t.db
      .select({ id: replacements.id })
      .from(replacements)
      .innerJoin(worlds, eq(worlds.id, replacements.replacedWorldId))
      .where(eq(worlds.launchId, launchId))
  ).length;

test("someone away on the last questions past the limit is dropped, and their world is replaced", async () => {
  const l = await launched({ awaySeconds: 60 });
  const { a, b } = await pairAt(l, "end-survey");
  b.client.close();
  await awayFor(b.id, 61);
  await vi.waitFor(async () => expect((await person(b.id)).ending).toBe("dropped"), {
    timeout: 4000,
  });
  expect(await replacementsOf(l.launchId)).toBe(1);
  // The partner carries on where they are: not ended, not moved back.
  await settle();
  expect((await person(a.id)).ending).toBeNull();
  expect(a.client.flow.view.key).toBe("end-survey");
  a.client.answer("end-survey", { how: "fine" });
  await a.client.waitForStage("back", 3000);
});

test("a study that requires no stage has nothing to replace, so nobody is dropped", async () => {
  const l = await launched({ awaySeconds: 60, complete: [] });
  const { b } = await pairAt(l, "end-survey");
  b.client.close();
  await awayFor(b.id, 61);
  await settle();
  expect((await person(b.id)).ending).toBeNull();
  expect(await replacementsOf(l.launchId)).toBe(0);
});

test("someone who has answered every required stage isn't dropped, though they're on that stage", async () => {
  const l = await launched({ awaySeconds: 60 });
  const { b } = await pairAt(l, "end-survey");
  b.client.answer("end-survey", { how: "fine" });
  await vi.waitFor(async () => {
    const [row] = await t.db.select().from(participants).where(eq(participants.externalId, b.id));
    expect(row?.ending).toBeNull();
  });
  b.client.close();
  await awayFor(b.id, 61);
  await settle();
  expect((await person(b.id)).ending).toBeNull();
  expect(await replacementsOf(l.launchId)).toBe(0);
});

test("someone away on a held stage with everything answered isn't dropped", async () => {
  const l = await launched({ awaySeconds: 60 });
  const { a, b } = await pairAt(l, "end-survey");
  a.client.answer("end-survey", { how: "fine" });
  b.client.answer("end-survey", { how: "fine" });
  await a.client.waitForStage("back", 3000);
  await b.client.waitForStage("back", 3000);
  b.client.close();
  await awayFor(b.id, 61);
  await settle();
  expect((await person(b.id)).ending).toBeNull();
  expect(await replacementsOf(l.launchId)).toBe(0);
  expect((await person(a.id)).ending).toBeNull();
});

test("someone who is back before the limit isn't dropped", async () => {
  const l = await launched({ awaySeconds: 60 });
  const { b } = await pairAt(l, "end-survey");
  b.client.close();
  // Past the grace period, short of the limit.
  await awayFor(b.id, 30);
  await settle();
  expect((await person(b.id)).ending).toBeNull();
  const back = await connectWithSession(server.url, b.session);
  open.push(back);
  await vi.waitFor(async () => expect((await person(b.id)).awaySince).toBeNull());
  await settle();
  expect((await person(b.id)).ending).toBeNull();
  expect(await replacementsOf(l.launchId)).toBe(0);
});

test("someone away at a link stage is never dropped", async () => {
  const l = await launched({ awaySeconds: 60, link: true });
  const { b } = await pairAt(l, "out");
  b.client.close();
  await awayFor(b.id, 3000);
  await settle();
  expect((await person(b.id)).ending).toBeNull();
  expect(await replacementsOf(l.launchId)).toBe(0);
});

test("without a limit set, someone away on the last questions is never dropped", async () => {
  const l = await launched();
  const { b } = await pairAt(l, "end-survey");
  b.client.close();
  await awayFor(b.id, 3000);
  await settle();
  expect((await person(b.id)).ending).toBeNull();
  expect(await replacementsOf(l.launchId)).toBe(0);
});
