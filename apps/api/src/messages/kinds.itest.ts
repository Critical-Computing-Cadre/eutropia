import { createHash } from "node:crypto";
import { events, importStudy, launchStudy, participants } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { exportStudy, readCsv } from "@eutropia/study-export";
import { parseStudy } from "@eutropia/study-files";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "../server.ts";
import {
  connectWithSession,
  type EnteredBody,
  enterByStudy,
  type TestClient,
} from "../test-client.ts";
import { acceptMessage } from "./accept.ts";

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

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

function verdicts() {
  const checked = parseStudy({
    name: `kinds-${crypto.randomUUID()}`,
    title: "Images and cards",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    media: { ai: { file: "media/ai.png", type: "image/png", sha256: sha256(PNG), bytes: 11 } },
    cards: { check: { title: "No such plan", line: "It's false.", site: "news.example" } },
    flow: [
      { key: "lobby", step: "lobby", waitSeconds: 10 },
      { key: "chat", step: "activity", channel: "main", seconds: 60, start: "together" },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  return checked.study;
}

async function arrive(code: string) {
  const entered = await enterByStudy(copy.url, code);
  if (entered.status !== 200) throw new Error(`Entering was refused (${entered.status}).`);
  const client = await connectWithSession(copy.url, (entered.body as EnteredBody).session);
  open.push(client);
  return client;
}

test("an import refuses an image that's missing or not as it was read", async () => {
  const study = verdicts();
  const team = await testTeam(t.db);
  await expect(importStudy(t.db, study, team)).rejects.toThrow(
    "The image ai (media/ai.png) wasn't given with the study.",
  );
  await expect(importStudy(t.db, study, team, { ai: new Uint8Array([1]) })).rejects.toThrow(
    "The image ai (media/ai.png) changed after the study was read.",
  );
});

test("an image and a card reach the other seat as what they are, and the export says so", async () => {
  const study = verdicts();
  const version = await importStudy(t.db, study, await testTeam(t.db), { ai: PNG });
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  const a = await arrive(launch.code);
  const b = await arrive(launch.code);
  await a.waitForStage("chat", 10_000);
  await b.waitForStage("chat", 10_000);

  const seatOf = async (seat: string) => {
    const [row] = await t.db.execute<{ id: string }>(sql`
      select s.id from seats s join participants p on p.seat_id = s.id
      where p.launch_id = ${launch.launchId} and s.key = ${seat}`);
    if (!row) throw new Error(`No seat ${seat}.`);
    return row.id;
  };
  const sender = a.seat === "a" ? a : b;
  const receiver = sender === a ? b : a;
  const from = await seatOf(sender.seat ?? "");
  const image = await acceptMessage(t.db, {
    seatId: from,
    channelKey: "main",
    clientId: "image-1",
    text: "I asked an AI",
    kind: "image",
    content: { image: "ai", marks: ["forwarded"] },
  });
  await acceptMessage(t.db, {
    seatId: from,
    channelKey: "main",
    clientId: "card-1",
    text: "",
    kind: "card",
    content: { card: "check" },
  });
  const typed = await sender.send("plain words");

  const items = await receiver.waitForItems(3, 10_000);
  const [shownImage, shownCard, shownText] = items.map((item) => item.delivery);
  expect(shownImage).toMatchObject({
    kind: "image",
    text: "I asked an AI",
    content: { image: { url: `/media/${version.versionId}/ai` }, card: null, marks: ["forwarded"] },
  });
  expect(shownCard).toMatchObject({
    kind: "card",
    content: {
      image: null,
      card: { title: "No such plan", line: "It's false.", site: "news.example", imageUrl: null },
      marks: [],
    },
  });
  expect(shownText).toMatchObject({ kind: "text", content: null, text: "plain words" });

  // The image is served by its address, as it was imported.
  const served = await fetch(`${copy.url}/media/${version.versionId}/ai`);
  expect(served.status).toBe(200);
  expect(served.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG);
  expect((await fetch(`${copy.url}/media/${version.versionId}/nope`)).status).toBe(404);
  expect((await fetch(`${copy.url}/media/..%2F..%2Fetc/passwd`)).status).toBe(404);

  // Opening and closing the image is recorded. A message that isn't an image is ignored.
  receiver.sendRaw({ type: "image", messageId: image.messageId, open: true });
  receiver.sendRaw({ type: "image", messageId: image.messageId, open: false });
  receiver.sendRaw({ type: "image", messageId: typed.messageId, open: true });
  await vi.waitFor(
    async () => {
      const seen = await t.db
        .select({ type: events.type, payload: events.payload })
        .from(events)
        .where(and(isNotNull(events.seatId), sql`${events.type} like 'image.%'`))
        .orderBy(events.id);
      expect(seen).toEqual([
        { type: "image.opened", payload: { messageId: image.messageId } },
        { type: "image.closed", payload: { messageId: image.messageId } },
      ]);
    },
    { timeout: 5000 },
  );

  const files = await exportStudy(t.db, version.studyId, { by: "a test" });
  const sent = readCsv(files.get("messages.csv") ?? "");
  expect(sent.map(({ kind, image, card, marks }) => ({ kind, image, card, marks }))).toEqual([
    { kind: "image", image: "ai", card: "", marks: "forwarded" },
    { kind: "card", image: "", card: "check", marks: "" },
    { kind: "text", image: "", card: "", marks: "" },
  ]);
  const shown = readCsv(files.get("shown.csv") ?? "").filter((row) => row.kind === "image");
  expect(shown).toHaveLength(2);
  expect(shown.every((row) => row.image === "ai" && row.marks === "forwarded")).toBe(true);
  // Nobody here is an AI or withdrew; the people's rows are untouched by any of this.
  const people = await t.db
    .select({ id: participants.id })
    .from(participants)
    .where(eq(participants.launchId, launch.launchId));
  expect(people).toHaveLength(2);
});
