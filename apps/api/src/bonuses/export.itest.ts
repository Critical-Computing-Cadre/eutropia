import {
  draws,
  ledger,
  participants,
  pausePayments,
  payments,
  resumePayments,
  settlePayment,
} from "@eutropia/db";
import { type TestDb, withTestDb } from "@eutropia/db/testing";
import { createProlificClient } from "@eutropia/recruit";
import { standInProlificApi } from "@eutropia/recruit/testing";
import { exportStudy, readCsv } from "@eutropia/study-export";
import { asc, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { oweBonuses } from "./ledger.ts";
import { payBonuses, paySetUp, setUpBonuses } from "./pay.ts";
import { answerMoney, finishPeople, makePair, type Pair } from "./test-pairs.ts";

const TOKEN = "an-export-token-9b2d";

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

const api = standInProlificApi({ token: TOKEN });
const client = createProlificClient({ token: TOKEN, fetch: api.fetch });

async function owedPair(options: Parameters<typeof makePair>[1] = {}): Promise<Pair> {
  const p = await makePair(t.db, options);
  await answerMoney(t.db, p, ["a", "b"]);
  await finishPeople(t.db, p.person("a"), p.person("b"));
  for (let i = 0; i < 10; i++) if ((await oweBonuses(t.db)) === 0) break;
  return p;
}

const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/;

test("the ledger, the draws and the payments export, joined by ids, with no token and no Prolific session", async () => {
  // One pair paid; another uncertain, then settled by hand as paid.
  const paid = await owedPair();
  for (let i = 0; i < 5; i++) if ((await payBonuses(t.db, client)) === 0) break;
  const settled = await owedPair({ launch: paid.launch });
  await setUpBonuses(t.db, client);
  api.failNext(500);
  await paySetUp(t.db, client);
  const [unsure] = await t.db.select().from(payments).where(eq(payments.worldId, settled.worldId));
  if (unsure?.status !== "uncertain") throw new Error("expected an uncertain payment");
  await settlePayment(t.db, unsure.id, "paid", "command line");

  const files = await exportStudy(t.db, paid.launch.studyId, { by: "a test" });
  const worldIds = [paid.worldId, settled.worldId];

  const ledgerCsv = files.get("ledger.csv") ?? "";
  expect(ledgerCsv.split("\r\n")[0]).toBe(
    "ledger_id,participant_id,world_id,reason,cents,draw_id,payment_id,at",
  );
  const owed = await t.db
    .select()
    .from(ledger)
    .where(inArray(ledger.worldId, worldIds))
    .orderBy(asc(ledger.at), asc(ledger.id));
  const rows = readCsv(ledgerCsv);
  expect(rows).toHaveLength(16);
  expect(rows.map((row) => row.ledger_id).toSorted()).toEqual(owed.map((row) => row.id).toSorted());
  for (const row of rows) {
    const it = owed.find((one) => one.id === row.ledger_id);
    expect(row).toMatchObject({
      participant_id: it?.participantId,
      world_id: it?.worldId,
      reason: it?.reason,
      cents: String(it?.amountCents),
      draw_id: it?.drawId,
      payment_id: it?.paymentId,
    });
    expect(row.reason).toMatch(/^money:judge-[1-4]$/);
    expect(row.at).toMatch(UTC);
  }

  const drawn = await t.db.select().from(draws).where(inArray(draws.worldId, worldIds));
  const drawsCsv = files.get("draws.csv") ?? "";
  expect(drawsCsv.split("\r\n")[0]).toBe("draw_id,world_id,stage,seat,at");
  const drawRows = readCsv(drawsCsv);
  expect(drawRows).toHaveLength(8);
  for (const row of drawRows) {
    const it = drawn.find((one) => one.id === row.draw_id);
    expect(row.world_id).toBe(it?.worldId);
    expect(row.stage).toBe(it?.stageKey);
    // The seat's key, as in the study's file.
    expect(["a", "b"]).toContain(row.seat);
    expect(row.at).toMatch(UTC);
  }
  expect(drawRows.map((row) => row.stage).toSorted()).toEqual([
    "judge-1",
    "judge-1",
    "judge-2",
    "judge-2",
    "judge-3",
    "judge-3",
    "judge-4",
    "judge-4",
  ]);

  const paymentsCsv = files.get("payments.csv") ?? "";
  expect(paymentsCsv.split("\r\n")[0]).toBe(
    "payment_id,world_id,prolific_bonus_id,cents,total_cents,status,problem,created_at,paying_at,paid_at,failed_at,settled_by",
  );
  const made = await t.db.select().from(payments).where(inArray(payments.worldId, worldIds));
  const paymentRows = readCsv(paymentsCsv);
  expect(paymentRows).toHaveLength(2);
  for (const row of paymentRows) {
    const it = made.find((one) => one.id === row.payment_id);
    expect(row).toMatchObject({
      world_id: it?.worldId,
      prolific_bonus_id: it?.prolificBonusId,
      cents: "200",
      total_cents: "210",
      status: "paid",
      failed_at: "",
    });
    expect(row.created_at).toMatch(UTC);
    expect(row.paying_at).toMatch(UTC);
    expect(row.paid_at).toMatch(UTC);
  }
  const bySettling = paymentRows.find((row) => row.world_id === settled.worldId);
  expect(bySettling?.settled_by).toBe("command line");
  expect(bySettling?.problem).toMatch(/^Prolific answered 500 when paying/);
  expect(paymentRows.find((row) => row.world_id === paid.worldId)?.settled_by).toBe("");

  // No token, and no Prolific session id, in any of the three.
  const sessions = await t.db
    .select({ id: participants.externalSessionId })
    .from(participants)
    .where(eq(participants.launchId, paid.launchId));
  for (const text of [ledgerCsv, drawsCsv, paymentsCsv]) {
    expect(text).not.toContain(TOKEN);
    for (const session of sessions) expect(text).not.toContain(session.id ?? "no session");
  }
  for (const [, text] of files) expect(text).not.toContain(TOKEN);

  // Each file is in the codebook, with its columns, and the settling is in events.csv.
  const codebook = files.get("codebook.md") ?? "";
  for (const name of ["ledger.csv", "draws.csv", "payments.csv"]) {
    expect(codebook).toContain(`## ${name}`);
  }
  for (const column of ["draw_id", "prolific_bonus_id", "total_cents", "settled_by"]) {
    expect(codebook).toContain(`| \`${column}\` |`);
  }
  const logged = readCsv(files.get("events.csv") ?? "").map((row) => row.type);
  expect(logged).toContain("payment.settled");
  expect(logged).toContain("bonus.owed");
});

test("pausing and resuming a launch's payments are in its events", async () => {
  const p = await makePair(t.db);
  await pausePayments(t.db, p.launchId, "ada@example.org");
  await resumePayments(t.db, p.launchId, "ada@example.org");
  const files = await exportStudy(t.db, p.launch.studyId, { by: "a test" });
  const logged = readCsv(files.get("events.csv") ?? "").map((row) => row.type);
  expect(logged).toEqual(
    expect.arrayContaining(["payments.paused", "payments.resumed", "study.launched"]),
  );
});
