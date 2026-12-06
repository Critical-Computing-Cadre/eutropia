import { launches, launchStudy, ledger, participants, payments } from "@eutropia/db";
import { type TestDb, withTestDb } from "@eutropia/db/testing";
import { createProlificClient } from "@eutropia/recruit";
import { standInProlificApi } from "@eutropia/recruit/testing";
import { exportStudy, readCsv } from "@eutropia/study-export";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { oweBonuses } from "./bonuses/ledger.ts";
import { payBonuses } from "./bonuses/pay.ts";
import { answerMoney, finishPeople, makePair, openLaunch } from "./bonuses/test-pairs.ts";
import { startServer } from "./server.ts";
import { enterByStudy } from "./test-client.ts";

const TOKEN = "a-simulated-token-9c2d";
let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

test("a simulated pair is owed its bonus, but Prolific is never called and nothing is spent", async () => {
  const api = standInProlificApi({ token: TOKEN });
  const client = createProlificClient({ token: TOKEN, fetch: api.fetch });
  const p = await makePair(t.db, { simulated: true });
  await answerMoney(t.db, p, ["a", "b"]);
  await finishPeople(t.db, p.person("a"), p.person("b"));
  await oweBonuses(t.db);
  // The ledger shows what the study would have paid.
  expect(await t.db.$count(ledger, eq(ledger.worldId, p.worldId))).toBe(8);
  for (let i = 0; i < 3; i++) await payBonuses(t.db, client);
  expect(api.requests).toEqual([]);
  expect(await t.db.$count(payments, eq(payments.worldId, p.worldId))).toBe(0);
});

test("the export leaves a simulated launch out, unless it's named", async () => {
  const p = await makePair(t.db, { simulated: true });
  await finishPeople(t.db, p.person("a"), p.person("b"));
  const all = await exportStudy(t.db, p.launch.studyId, { by: "a test" });
  expect(readCsv(all.get("people.csv") ?? "")).toEqual([]);
  const named = await exportStudy(t.db, p.launch.studyId, { by: "a test", launchId: p.launchId });
  expect(readCsv(named.get("people.csv") ?? "")).toHaveLength(2);
});

test("a simulated launch lets people in with no Prolific ID, as simulated", async () => {
  const launch = await openLaunch(t.db, { simulated: true });
  const [row] = await t.db.select().from(launches).where(eq(launches.id, launch.launchId));
  const server = await startServer({
    port: 0,
    databaseUrl: t.url,
    secureCookies: false,
    prolific: null,
  });
  try {
    const entered = await enterByStudy(`http://127.0.0.1:${server.port}`, row?.code ?? "");
    expect(entered.status).toBe(200);
    const people = await t.db
      .select({ source: participants.source, externalId: participants.externalId })
      .from(participants)
      .where(eq(participants.launchId, launch.launchId));
    expect(people).toEqual([{ source: "simulated", externalId: null }]);
  } finally {
    await server.close();
  }
  // A real launch of the same study still needs its ID.
  const real = await openLaunch(t.db);
  const [realRow] = await t.db.select().from(launches).where(eq(launches.id, real.launchId));
  const again = await startServer({
    port: 0,
    databaseUrl: t.url,
    secureCookies: false,
    prolific: null,
  });
  try {
    const refused = await enterByStudy(`http://127.0.0.1:${again.port}`, realRow?.code ?? "");
    expect(refused.status).not.toBe(200);
  } finally {
    await again.close();
  }
});

test("a simulated launch and a real one can't be open at once, either way round", async () => {
  const simulated = await openLaunch(t.db, { simulated: true });
  const version = { studyId: simulated.studyId, versionId: simulated.versionId };
  const real = await launchStudy(t.db, { ...version, by: "a test" });
  expect(real.status).toBe("already-open");
  await t.db
    .update(launches)
    .set({ closedAt: new Date(), closedBy: "a test" })
    .where(eq(launches.id, simulated.launchId));
  expect((await launchStudy(t.db, { ...version, by: "a test" })).status).toBe("launched");
  expect((await launchStudy(t.db, { ...version, by: "a test", simulated: true })).status).toBe(
    "already-open",
  );
});
