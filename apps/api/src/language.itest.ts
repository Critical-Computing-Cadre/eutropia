import type { ServerMessage } from "@eutropia/core";
import { importStudy, launchStudy, participants } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "./server.ts";
import {
  connectWithSession,
  type EnteredBody,
  enterByStudy,
  type TestClient,
} from "./test-client.ts";

let t: TestDb;
let copy: { url: string; close(): Promise<void> };
const open: TestClient[] = [];

beforeAll(async () => {
  t = await withTestDb();
  const server = await startServer({ port: 0, databaseUrl: t.url, sweepMs: 200 });
  copy = { url: `http://127.0.0.1:${server.port}`, close: server.close };
});
afterEach(() => {
  for (const client of open.splice(0)) client.close();
});
afterAll(async () => {
  await copy.close();
  await t.close();
});

const text = (words: string) => [{ kind: "paragraph", spans: [{ text: words }] }];

/** A study whose one cell is in Hinglish, so every world is. */
async function launched() {
  const checked = parseStudy({
    name: `language-${crypto.randomUUID()}`,
    title: "A study in Hinglish",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    language: "hi-Latn",
    texts: { "hi-Latn": { chatEnded: "Chat khatam ho gaya." } },
    flow: [
      { key: "lobby", step: "lobby", waitSeconds: 10 },
      { key: "chat", step: "activity", channel: "main", seconds: 60, start: "together" },
      { key: "done", step: "end", blocks: text("Shukriya.") },
    ],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  return launch;
}

async function arrive(code: string) {
  const entered = await enterByStudy(copy.url, code);
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  const client = await connectWithSession(copy.url, (entered.body as EnteredBody).session);
  open.push(client);
  return client;
}

const newestReady = (client: TestClient) =>
  client.others
    .filter(
      (message): message is Extract<ServerMessage, { type: "ready" }> => message.type === "ready",
    )
    .at(-1);

test("the app is told the study's language and its words, and the export keeps the language", async () => {
  const launch = await launched();
  const one = await arrive(launch.code);
  const two = await arrive(launch.code);
  await vi.waitFor(() => {
    if (!one.seat || !two.seat) throw new Error("not matched yet");
  });

  for (const client of [one, two]) {
    const ready = newestReady(client);
    expect(ready?.language).toBe("hi-Latn");
    expect(ready?.dir).toBe("ltr");
    expect(ready?.texts.chatEnded).toBe("Chat khatam ho gaya.");
    // A key the study left out keeps the English.
    expect(ready?.texts.partnerLeft).toMatch(/^Your partner left/);
  }
  const people = await t.db
    .select({ language: participants.language })
    .from(participants)
    .where(eq(participants.launchId, launch.launchId));
  expect(people).toEqual([{ language: "hi-Latn" }, { language: "hi-Latn" }]);
});
