import path from "node:path";
import { startServer } from "@eutropia/api/server";
import { importStudy, launchStudy } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy } from "@eutropia/study-files";
import { afterAll, beforeAll, expect, test } from "vitest";
import { throughLobby } from "./lobby.ts";

let t: TestDb;
const stops: (() => Promise<void>)[] = [];
let urls: string[];

beforeAll(async () => {
  t = await withTestDb();
  const copies = [
    await startServer({ port: 0, databaseUrl: t.url }),
    await startServer({ port: 0, databaseUrl: t.url }),
  ];
  urls = copies.map((copy) => `http://127.0.0.1:${copy.port}`);
  stops.push(...copies.map((copy) => copy.close));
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
