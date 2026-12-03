import path from "node:path";
import { startServer } from "@eutropia/api/server";
import { importStudy, launchStudy, strokes } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { anthropicProvider } from "@eutropia/models";
import { standInServer } from "@eutropia/models/testing";
import { loadStudy } from "@eutropia/study-files";
import { afterAll, beforeAll, expect, test } from "vitest";
import { onThisMachine } from "./example.ts";
import { throughLobby } from "./lobby.ts";

let t: TestDb;
const stops: (() => Promise<void>)[] = [];
let urls: string[];

beforeAll(async () => {
  t = await withTestDb();
  // load-rounds spell-checks every message. Never the real model: .env may hold a real key.
  const model = await standInServer();
  model.fallback = (body) => {
    const [turn] = body.messages as { content: string }[];
    return { text: JSON.stringify({ text: turn?.content.replace("rigth", "right") }) };
  };
  const models = { anthropic: anthropicProvider({ apiKey: "stand-in", baseUrl: model.url }) };
  const copies = [
    await startServer({ port: 0, databaseUrl: t.url, models }),
    await startServer({ port: 0, databaseUrl: t.url, models }),
  ];
  urls = copies.map((copy) => `http://127.0.0.1:${copy.port}`);
  stops.push(...copies.map((copy) => copy.close), model.close);
});
afterAll(async () => {
  for (const stop of stops) await stop();
  await t.close();
});

test("everyone arrives by the link, is matched in the lobby, and chats, with nothing lost", async () => {
  const loaded = await loadStudy(
    path.resolve(import.meta.dirname, "../../../studies/examples/load-test"),
  );
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const version = await importStudy(t.db, loaded.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");

  const result = await throughLobby({ urls, code: launch.code, pairs: 20, seconds: 5 });
  expect(result.people).toBe(40);
  expect(result.matched).toBe(40);
  expect(result.sent).toBeGreaterThan(40);
  expect(result.received).toBe(result.sent);
  expect(result.lost).toBe(0);
  expect(result.repeated).toBe(0);
  expect(result.matchP95Ms).not.toBeNull();
  expect(result.p95Ms).toBeLessThan(1000);
}, 60_000);

test("a server copy stopping mid-chat loses nothing: its people come back on the other", async () => {
  const restartDb = t;
  const extra = await startServer({ port: 0, databaseUrl: restartDb.url, sweepMs: 200 });
  const extraUrl = `http://127.0.0.1:${extra.port}`;
  const loaded = await loadStudy(
    path.resolve(import.meta.dirname, "../../../studies/examples/load-test"),
  );
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const version = await importStudy(
    t.db,
    { ...loaded.study, name: "load-test-restart" },
    await testTeam(t.db),
  );
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");

  const running = throughLobby({
    urls: [extraUrl, urls[0] ?? ""],
    code: launch.code,
    pairs: 10,
    seconds: 8,
  });
  await new Promise((resolve) => setTimeout(resolve, 4000));
  await extra.close();
  const result = await running;
  expect(result.matched).toBe(20);
  expect(result.reconnects).toBeGreaterThanOrEqual(10);
  expect(result.sent).toBeGreaterThan(40);
  expect(result.lost).toBe(0);
  expect(result.repeated).toBe(0);
}, 90_000);

test("in a map round, the followers draw while everyone chats, and every line is kept", async () => {
  const loaded = await loadStudy(
    path.resolve(import.meta.dirname, "../../../studies/examples/load-rounds"),
  );
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const version = await importStudy(t.db, loaded.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");

  const result = await throughLobby({
    urls,
    code: launch.code,
    pairs: 10,
    seconds: 5,
    delay: loaded.study.delay,
  });
  expect(result.matched).toBe(20);
  expect(result.lost).toBe(0);
  // Every message was held by the delay rule and spell-checked: each arrived corrected.
  expect(result.corrected).toBe(result.received);
  // Ten followers, a line every two seconds for five seconds: two or three lines each.
  expect(result.strokesSent).toBeGreaterThanOrEqual(20);
  expect(result.strokesSaved).toBe(result.strokesSent);
  // Only the followers drew: one seat in each pair.
  const drew = await t.db.selectDistinct({ seatId: strokes.seatId }).from(strokes);
  expect(drew).toHaveLength(10);
  // A follower who connects again is sent their drawing.
  expect(result.strokesFrameBytes).toBeGreaterThan(100);
}, 60_000);

test("on this machine, with a stand-in model: the spell-checks settle, and nothing is lost", async () => {
  const result = await onThisMachine({
    folder: path.resolve(import.meta.dirname, "../../../studies/examples/load-rounds"),
    pairs: 4,
    seconds: 4,
    modelMs: 800,
  });
  expect(result.matched).toBe(8);
  expect(result.lost).toBe(0);
  expect(result.sent).toBeGreaterThan(8);
  // The stand-in answers well inside the delay, so its corrections are applied.
  expect(result.spellChecks.applied).toBe(result.sent);
  expect(result.corrected).toBe(result.received);
  expect(result.lateShare).toBe(0);
  expect(result.spellJobsOpenMax).toBeGreaterThan(0);
  expect(result.releasePasses).toBeGreaterThan(0);
  expect(result.releaseMaxMs).not.toBeNull();
}, 60_000);
