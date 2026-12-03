import { events, launches, ledger, payments, prolificStatus } from "@eutropia/db";
import { type TestDb, withTestDb } from "@eutropia/db/testing";
import { createProlificClient, type ProlificClient } from "@eutropia/recruit";
import { serveStandInProlificApi, standInProlificApi } from "@eutropia/recruit/testing";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, type MockInstance, test, vi } from "vitest";
import { startServer } from "../server.ts";
import { oweBonuses } from "./ledger.ts";
import { clearTokenRefusal, payBonuses, paySetUp, setUpBonuses } from "./pay.ts";
import {
  answerMoney,
  finishPeople,
  JUDGES,
  launchAgain,
  makePair,
  type Pair,
} from "./test-pairs.ts";

const TOKEN = "the-right-token-7f3a9c";
const WRONG = "a-wrong-token-c0ffee42";

let t: TestDb;
/** Every line logged while these tests run, to search for the tokens at the end. */
const logged: string[] = [];
const spies: MockInstance[] = [];
beforeAll(async () => {
  t = await withTestDb();
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    const original = console[method].bind(console);
    spies.push(
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
        original(...args);
      }),
    );
  }
});
afterAll(async () => {
  for (const spy of spies) spy.mockRestore();
  await t.close();
  // No token in any log line, from any test in this file.
  for (const line of logged) {
    expect(line).not.toContain(TOKEN);
    expect(line).not.toContain(WRONG);
  }
});

/** A stand-in for Prolific's API, and a client that talks to it with the token given. */
function prolific(token = TOKEN) {
  const api = standInProlificApi({ token: TOKEN });
  const client = createProlificClient({ token, fetch: api.fetch });
  return { api, client };
}

/**
 * A pair that finished the study, with what they're owed written by `oweBonuses`: 50 cents a
 * round between them, so 200 cents in all. The stand-in adds 10 cents of fees.
 */
async function owedPair(options: Parameters<typeof makePair>[1] = {}): Promise<Pair> {
  const p = await makePair(t.db, options);
  await answerMoney(t.db, p, ["a", "b"]);
  await finishPeople(t.db, p.person("a"), p.person("b"));
  for (let i = 0; i < 10; i++) {
    if ((await oweBonuses(t.db)) === 0) break;
  }
  const owed = await t.db.$count(ledger, eq(ledger.worldId, p.worldId));
  if (owed === 0) throw new Error("expected the pair to be owed");
  return p;
}

/** Sums each person's ledger rows: what Prolific should be asked to pay them. */
async function owedCents(p: Pair): Promise<Map<string, number>> {
  const rows = await t.db.select().from(ledger).where(eq(ledger.worldId, p.worldId));
  const sums = new Map<string, number>();
  for (const row of rows) {
    sums.set(row.participantId, (sums.get(row.participantId) ?? 0) + row.amountCents);
  }
  return sums;
}

function paymentsOf(worldId: string) {
  return t.db
    .select()
    .from(payments)
    .where(eq(payments.worldId, worldId))
    .orderBy(payments.createdAt);
}

function eventsOf(worldId: string) {
  return t.db
    .select({ type: events.type, payload: events.payload })
    .from(events)
    .where(and(eq(events.worldId, worldId), sql`${events.type} like 'payment.%'`))
    .orderBy(events.id);
}

/** The stand-in's bonuses set up for this pair, found by their people's session ids. */
async function bonusesOf(api: ReturnType<typeof prolific>["api"], p: Pair) {
  const sessions = await t.db.execute<{ id: string }>(sql`
    select external_session_id as id from participants
    where id in (${p.person("a")}, ${p.person("b")})`);
  const ids = new Set(sessions.map((row) => row.id));
  return [...api.bonuses.entries()].filter(([, bonus]) =>
    bonus.lines.some((line) => ids.has(line.submissionId)),
  );
}

/** Runs the payer until it finds nothing to do, as beats would. */
async function beats(client: ProlificClient | null) {
  for (let i = 0; i < 10; i++) {
    if ((await payBonuses(t.db, client)) === 0) return;
  }
}

/** As if this many minutes had passed since every payment of the world was made. */
async function minutesPass(worldId: string, minutes: number) {
  await t.db.execute(sql`
    update payments set created_at = created_at - make_interval(mins => ${minutes}),
      paying_at = paying_at - make_interval(mins => ${minutes}),
      failed_at = failed_at - make_interval(mins => ${minutes})
    where world_id = ${worldId}`);
}

test("a finished pair is paid once: one bonus, a line each, paid once", async () => {
  const { api, client } = prolific();
  const p = await owedPair();
  const owed = await owedCents(p);
  await beats(client);

  const found = await bonusesOf(api, p);
  expect(found).toHaveLength(1);
  const [bonusId, bonus] = found[0] ?? [];
  expect(bonus?.paid).toBe(1);
  expect(bonus?.studyId).toBe(p.launch.prolificStudyId);
  expect(bonus?.lines).toHaveLength(2);
  const total = [...owed.values()].reduce((sum, cents) => sum + cents, 0);
  expect(bonus?.lines.reduce((sum, line) => sum + line.cents, 0)).toBe(total);
  expect(total).toBe(200);

  const [payment, ...more] = await paymentsOf(p.worldId);
  expect(more).toHaveLength(0);
  expect(payment).toMatchObject({
    status: "paid",
    prolificBonusId: bonusId,
    amountCents: 200,
    totalCents: 210,
    launchId: p.launchId,
  });
  expect(payment?.paidAt).toBeInstanceOf(Date);
  // Every positive row is in the payment.
  const rows = await t.db.select().from(ledger).where(eq(ledger.worldId, p.worldId));
  expect(rows.every((row) => row.paymentId === payment?.id)).toBe(true);
  expect((await eventsOf(p.worldId)).map((e) => e.type)).toEqual([
    "payment.set-up",
    "payment.paid",
  ]);

  // Later beats do nothing more.
  const before = api.requests.length;
  await beats(client);
  expect(api.requests.length).toBe(before);
});

test("each line is a person's own total, with their own session id", async () => {
  const { api, client } = prolific();
  const p = await owedPair();
  const owed = await owedCents(p);
  await beats(client);
  const [[, bonus] = []] = await bonusesOf(api, p);
  const sessions = await t.db.execute<{ id: string; session: string }>(sql`
    select id, external_session_id as session from participants
    where id in (${p.person("a")}, ${p.person("b")})`);
  for (const person of sessions) {
    const line = bonus?.lines.find((candidate) => candidate.submissionId === person.session);
    expect(line?.cents).toBe(owed.get(person.id));
  }
});

test("a world owed only zero amounts makes no payment", async () => {
  const { api, client } = prolific();
  const p = await makePair(t.db);
  await answerMoney(t.db, p, ["a", "b"], JUDGES, {
    a: { you: 0, partner: 0 },
    b: { you: 0, partner: 0 },
  });
  await finishPeople(t.db, p.person("a"), p.person("b"));
  await oweBonuses(t.db);
  expect(await t.db.$count(ledger, eq(ledger.worldId, p.worldId))).toBe(8);
  await beats(client);
  expect(await paymentsOf(p.worldId)).toHaveLength(0);
  expect(api.requests).toHaveLength(0);
});

test("people from two Prolific studies, or a missing id, make a failed payment and no call", async () => {
  const { api, client } = prolific();
  const mixed = await owedPair({ ids: { b: { study: "anotherstudy" } } });
  const missing = await owedPair({ ids: { a: { session: null } } });
  await beats(client);
  expect(api.requests).toHaveLength(0);
  for (const p of [mixed, missing]) {
    const [payment, ...more] = await paymentsOf(p.worldId);
    expect(more).toHaveLength(0);
    expect(payment?.status).toBe("failed");
    expect(payment?.problem).toBeTruthy();
    expect(payment?.prolificBonusId).toBeNull();
    // The rows are free again for a later try.
    const rows = await t.db.select().from(ledger).where(eq(ledger.worldId, p.worldId));
    expect(rows.every((row) => row.paymentId === null)).toBe(true);
    expect((await eventsOf(p.worldId)).map((e) => e.type)).toEqual(["payment.failed"]);
  }
  expect((await paymentsOf(mixed.worldId))[0]?.problem).toMatch(/study/i);
  expect((await paymentsOf(missing.worldId))[0]?.problem).toMatch(/session/i);
});

test("a 400 at set-up fails; no retry for 10 minutes, then it's paid", async () => {
  const { api, client } = prolific();
  const p = await owedPair();
  api.failNext(400);
  await beats(client);
  const [failed] = await paymentsOf(p.worldId);
  expect(failed?.status).toBe("failed");
  expect(failed?.problem).toContain("400");
  expect(failed?.problem).toContain("Failed on purpose.");
  expect(api.requests).toHaveLength(1);

  // Nine minutes on, it still waits.
  await minutesPass(p.worldId, 9);
  await beats(client);
  expect(api.requests).toHaveLength(1);

  await minutesPass(p.worldId, 2);
  await beats(client);
  const all = await paymentsOf(p.worldId);
  expect(all.map((payment) => payment.status)).toEqual(["failed", "paid"]);
  const found = await bonusesOf(api, p);
  expect(found).toHaveLength(1);
  expect(found[0]?.[1].paid).toBe(1);
  const rows = await t.db.select().from(ledger).where(eq(ledger.worldId, p.worldId));
  expect(rows.every((row) => row.paymentId === all[1]?.id)).toBe(true);
});

test("three failures stop the tries", async () => {
  const { api, client } = prolific();
  const p = await owedPair();
  for (let i = 0; i < 3; i++) {
    api.failNext(500);
    await beats(client);
    await minutesPass(p.worldId, 11);
  }
  expect((await paymentsOf(p.worldId)).map((payment) => payment.status)).toEqual([
    "failed",
    "failed",
    "failed",
  ]);
  expect(api.requests).toHaveLength(3);
  await beats(client);
  expect(api.requests).toHaveLength(3);
  expect(await paymentsOf(p.worldId)).toHaveLength(3);
});

test("a network failure at set-up fails it, with nothing paid", async () => {
  const { api, client } = prolific();
  const p = await owedPair();
  api.failNext("network");
  await beats(client);
  const [payment] = await paymentsOf(p.worldId);
  expect(payment?.status).toBe("failed");
  expect(payment?.problem).toContain("Could not reach Prolific");
});

test("pausing holds the payment; resuming pays it", async () => {
  const { api, client } = prolific();
  const p = await owedPair();
  await t.db
    .update(launches)
    .set({ paymentsPausedAt: sql`clock_timestamp()`, paymentsPausedBy: "a test" })
    .where(eq(launches.id, p.launchId));
  await beats(client);
  expect(await paymentsOf(p.worldId)).toHaveLength(0);
  expect(api.requests).toHaveLength(0);

  await t.db
    .update(launches)
    .set({ paymentsPausedAt: null, paymentsPausedBy: null })
    .where(eq(launches.id, p.launchId));
  await beats(client);
  expect((await paymentsOf(p.worldId)).map((payment) => payment.status)).toEqual(["paid"]);
  expect((await bonusesOf(api, p))[0]?.[1].paid).toBe(1);
});

test("a pause after set-up holds the pay call, and resuming pays the same bonus once", async () => {
  const { api, client } = prolific();
  const p = await owedPair();
  await setUpBonuses(t.db, client);
  await t.db
    .update(launches)
    .set({ paymentsPausedAt: sql`clock_timestamp()`, paymentsPausedBy: "a test" })
    .where(eq(launches.id, p.launchId));
  await beats(client);
  expect((await paymentsOf(p.worldId)).map((payment) => payment.status)).toEqual(["set-up"]);
  expect((await bonusesOf(api, p))[0]?.[1].paid).toBe(0);

  await t.db
    .update(launches)
    .set({ paymentsPausedAt: null, paymentsPausedBy: null })
    .where(eq(launches.id, p.launchId));
  await beats(client);
  expect((await paymentsOf(p.worldId)).map((payment) => payment.status)).toEqual(["paid"]);
  const found = await bonusesOf(api, p);
  expect(found).toHaveLength(1);
  expect(found[0]?.[1].paid).toBe(1);
});

test("the cap is per study, across launches: a bonus that would pass it is refused, unpaid", async () => {
  const { api, client } = prolific();
  // $4.15: the first pair's 210 cents fit. The second's 200 still fit before fees, but with
  // Prolific's 10 cents the study would have spent 420, over 415.
  const first = await owedPair({ limitUsd: 4.15 });
  await beats(client);
  expect((await paymentsOf(first.worldId)).map((payment) => payment.status)).toEqual(["paid"]);

  // A second launch of the same study, after the first stops.
  await t.db
    .update(launches)
    .set({ closedAt: sql`clock_timestamp()`, closedBy: "a test" })
    .where(eq(launches.id, first.launchId));
  const second = await launchAgain(t.db, first.launch);
  const over = await owedPair({ launch: second });
  await beats(client);
  const [refused, ...more] = await paymentsOf(over.worldId);
  expect(more).toHaveLength(0);
  expect(refused?.status).toBe("refused");
  expect(refused?.problem).toBe("over the study's cap");
  expect(refused?.totalCents).toBe(210);
  // Prolific was asked to set it up, and keeps that unpaid; nothing more.
  const found = await bonusesOf(api, over);
  expect(found).toHaveLength(1);
  expect(found[0]?.[1].paid).toBe(0);
  const rows = await t.db.select().from(ledger).where(eq(ledger.worldId, over.worldId));
  expect(rows.every((row) => row.paymentId === null)).toBe(true);
  expect((await eventsOf(over.worldId)).map((e) => e.type)).toEqual(["payment.refused"]);

  // The refused pair isn't tried again on the next beats.
  const count = api.requests.length;
  await beats(client);
  expect(api.requests.length).toBe(count);
});

test("a bonus over the cap before any fees is refused without asking Prolific", async () => {
  const { api, client } = prolific();
  // $4.05: the first pair's 210 cents fit; the second's 200 would make 410.
  const first = await owedPair({ limitUsd: 4.05 });
  await beats(client);
  expect((await paymentsOf(first.worldId)).map((payment) => payment.status)).toEqual(["paid"]);
  const before = api.requests.length;
  const over = await owedPair({ launch: first.launch });
  await beats(client);
  const [refused] = await paymentsOf(over.worldId);
  expect(refused?.status).toBe("refused");
  expect(refused?.problem).toBe("over the study's cap");
  expect(api.requests.length).toBe(before);
});

test("a 500 when paying makes it uncertain, and it's never paid again", async () => {
  const { api, client } = prolific();
  const p = await owedPair();
  await setUpBonuses(t.db, client);
  api.failNext(500);
  await paySetUp(t.db, client);
  const [payment] = await paymentsOf(p.worldId);
  expect(payment?.status).toBe("uncertain");
  expect(payment?.problem).toContain("500");
  // The rows stay with the payment: it may have been paid.
  const rows = await t.db.select().from(ledger).where(eq(ledger.worldId, p.worldId));
  expect(rows.every((row) => row.paymentId === payment?.id)).toBe(true);

  const before = api.requests.length;
  await minutesPass(p.worldId, 60);
  await beats(client);
  expect(api.requests.length).toBe(before);
  expect(await paymentsOf(p.worldId)).toHaveLength(1);
  expect((await eventsOf(p.worldId)).map((e) => e.type)).toEqual([
    "payment.set-up",
    "payment.uncertain",
  ]);
});

test("a network failure when paying makes it uncertain", async () => {
  const { api, client } = prolific();
  const p = await owedPair();
  await setUpBonuses(t.db, client);
  api.failNext("network");
  await beats(client);
  expect((await paymentsOf(p.worldId)).map((payment) => payment.status)).toEqual(["uncertain"]);
});

test("a 400 when paying makes it uncertain, rows still linked, never paid again", async () => {
  const { api, client } = prolific();
  const p = await owedPair();
  await setUpBonuses(t.db, client);
  api.failNext(400);
  await paySetUp(t.db, client);
  const [unsure, ...more] = await paymentsOf(p.worldId);
  expect(more).toHaveLength(0);
  expect(unsure?.status).toBe("uncertain");
  expect(unsure?.problem).toContain("400");
  // Prolific may have paid before it said no: the rows stay with this payment.
  const rows = await t.db.select().from(ledger).where(eq(ledger.worldId, p.worldId));
  expect(rows.every((row) => row.paymentId === unsure?.id)).toBe(true);

  const before = api.requests.length;
  await minutesPass(p.worldId, 60);
  await beats(client);
  expect(api.requests.length).toBe(before);
  expect(await paymentsOf(p.worldId)).toHaveLength(1);
});

test("a restart after set-up pays once; a restart after the claim is uncertain", async () => {
  const { api, client } = prolific();
  const afterSetUp = await owedPair();
  // As if the server stopped just after setting it up.
  await setUpBonuses(t.db, client);
  const afterClaim = await owedPair();
  await setUpBonuses(t.db, client);
  // As if the server stopped just after claiming it, three minutes ago.
  await t.db.execute(sql`
    update payments set status = 'paying', paying_at = clock_timestamp() - interval '3 minutes'
    where world_id = ${afterClaim.worldId}`);

  // A new copy's client.
  const restarted = createProlificClient({ token: TOKEN, fetch: api.fetch });
  await beats(restarted);
  expect((await paymentsOf(afterSetUp.worldId)).map((payment) => payment.status)).toEqual(["paid"]);
  expect((await bonusesOf(api, afterSetUp))[0]?.[1].paid).toBe(1);

  const [stale] = await paymentsOf(afterClaim.worldId);
  expect(stale?.status).toBe("uncertain");
  expect(stale?.problem).toBe("the server stopped while paying; check Prolific");
  expect((await bonusesOf(api, afterClaim))[0]?.[1].paid).toBe(0);
  expect((await eventsOf(afterClaim.worldId)).map((e) => e.type)).toEqual([
    "payment.set-up",
    "payment.uncertain",
  ]);
});

test("a claim under two minutes old is left alone", async () => {
  const { api, client } = prolific();
  const p = await owedPair();
  await setUpBonuses(t.db, client);
  await t.db.execute(sql`
    update payments set status = 'paying', paying_at = clock_timestamp() - interval '1 minute'
    where world_id = ${p.worldId}`);
  await beats(client);
  expect((await paymentsOf(p.worldId)).map((payment) => payment.status)).toEqual(["paying"]);
  expect((await bonusesOf(api, p))[0]?.[1].paid).toBe(0);
  // Tidy up, so later tests' beats don't turn it uncertain.
  await t.db.execute(sql`
    update payments set status = 'uncertain', problem = 'tidied by a test'
    where world_id = ${p.worldId}`);
});

test("two payers at once set up and pay once", async () => {
  await beats(prolific().client);
  const { api } = prolific();
  const p = await owedPair();
  const one = createProlificClient({ token: TOKEN, fetch: api.fetch });
  const two = createProlificClient({ token: TOKEN, fetch: api.fetch });
  await Promise.all([payBonuses(t.db, one), payBonuses(t.db, two)]);
  await Promise.all([payBonuses(t.db, one), payBonuses(t.db, two)]);
  expect(api.requests).toEqual([
    { method: "POST", path: "/api/v1/submissions/bonus-payments/" },
    { method: "POST", path: expect.stringMatching(/^\/api\/v1\/bulk-bonus-payments\/.+\/pay\/$/) },
  ]);
  expect((await paymentsOf(p.worldId)).map((payment) => payment.status)).toEqual(["paid"]);
});

test("two copies of the server pay a pair once", async () => {
  await beats(prolific().client);
  const { api } = prolific();
  const copies = await Promise.all(
    [0, 1].map(() =>
      startServer({
        port: 0,
        databaseUrl: t.url,
        sweepMs: 20,
        prolific: createProlificClient({ token: TOKEN, fetch: api.fetch }),
      }),
    ),
  );
  try {
    const p = await owedPair();
    await vi.waitFor(
      async () => {
        const [payment] = await paymentsOf(p.worldId);
        expect(payment?.status).toBe("paid");
      },
      { timeout: 10_000, interval: 50 },
    );
    // A few more beats on both.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(api.requests).toHaveLength(2);
    const found = await bonusesOf(api, p);
    expect(found).toHaveLength(1);
    expect(found[0]?.[1].paid).toBe(1);
  } finally {
    await Promise.all(copies.map((copy) => copy.close()));
  }
});

test("a 401 stops every payment until a restart, and no token is logged", async () => {
  await beats(prolific().client);
  const { api, client: wrong } = prolific(WRONG);
  const p = await owedPair();
  const q = await owedPair();
  const from = logged.length;
  await beats(wrong);
  // One try, refused, and then nothing more for anyone.
  expect(api.requests).toHaveLength(1);
  const [status] = await t.db.select().from(prolificStatus);
  expect(status?.tokenRefusedAt).toBeInstanceOf(Date);
  expect(status?.problem).toBe("Prolific refused the token");
  const tried = [...(await paymentsOf(p.worldId)), ...(await paymentsOf(q.worldId))];
  expect(tried).toHaveLength(1);
  expect(tried[0]?.status).toBe("failed");

  // Even with a good token, nothing happens until the server starts again.
  const good = createProlificClient({ token: TOKEN, fetch: api.fetch });
  await minutesPass(p.worldId, 11);
  await minutesPass(q.worldId, 11);
  await beats(good);
  expect(api.requests).toHaveLength(1);

  // Nothing written holds a token: not the payments, not the events, not the status.
  const written = JSON.stringify([
    await t.db.select().from(payments),
    await t.db
      .select()
      .from(events)
      .where(inArray(events.worldId, [p.worldId, q.worldId])),
    await t.db.select().from(prolificStatus),
  ]);
  expect(written).not.toContain(WRONG);
  expect(written).not.toContain(TOKEN);
  for (const line of logged.slice(from)) {
    expect(line).not.toContain(WRONG);
    expect(line).not.toContain(TOKEN);
  }

  // Starting a copy clears it.
  await clearTokenRefusal(t.db);
  await beats(good);
  for (const world of [p, q]) {
    expect((await paymentsOf(world.worldId)).at(-1)?.status).toBe("paid");
  }
});

test("a 401 when paying makes it uncertain and stops the payer", async () => {
  await beats(prolific().client);
  const { api, client } = prolific();
  const p = await owedPair();
  await setUpBonuses(t.db, client);
  api.failNext(401);
  await beats(client);
  const [unsure] = await paymentsOf(p.worldId);
  expect(unsure?.status).toBe("uncertain");
  const rows = await t.db.select().from(ledger).where(eq(ledger.worldId, p.worldId));
  expect(rows.every((row) => row.paymentId === unsure?.id)).toBe(true);
  const [status] = await t.db.select().from(prolificStatus);
  expect(status?.tokenRefusedAt).toBeInstanceOf(Date);
  await clearTokenRefusal(t.db);
  const [cleared] = await t.db.select().from(prolificStatus);
  expect(cleared?.tokenRefusedAt).toBeNull();
  expect(cleared?.problem).toBeNull();
});

test("a 401 at one world's set-up stops the pay call for another's waiting set-up", async () => {
  await beats(prolific().client);
  const { api, client } = prolific();
  const waiting = await owedPair();
  await setUpBonuses(t.db, client);
  const refused = await owedPair();
  api.failNext(401);
  await beats(client);
  expect((await paymentsOf(waiting.worldId)).map((payment) => payment.status)).toEqual(["set-up"]);
  expect((await bonusesOf(api, waiting))[0]?.[1].paid).toBe(0);
  expect((await paymentsOf(refused.worldId)).map((payment) => payment.status)).toEqual(["failed"]);
  expect(api.requests.map((request) => request.path)).toEqual([
    "/api/v1/submissions/bonus-payments/",
    "/api/v1/submissions/bonus-payments/",
  ]);
  // Started again, it pays the waiting one once.
  await clearTokenRefusal(t.db);
  await paySetUp(t.db, client);
  expect((await paymentsOf(waiting.worldId)).map((payment) => payment.status)).toEqual(["paid"]);
  expect((await bonusesOf(api, waiting))[0]?.[1].paid).toBe(1);
});

test("stale claims are swept even while the token is refused", async () => {
  await beats(prolific().client);
  const { client } = prolific();
  const p = await owedPair();
  await setUpBonuses(t.db, client);
  await t.db.execute(sql`
    update payments set status = 'paying', paying_at = clock_timestamp() - interval '3 minutes'
    where world_id = ${p.worldId}`);
  await t.db
    .insert(prolificStatus)
    .values({ tokenRefusedAt: sql`clock_timestamp()`, problem: "Prolific refused the token" })
    .onConflictDoUpdate({
      target: prolificStatus.key,
      set: { tokenRefusedAt: sql`clock_timestamp()`, problem: "Prolific refused the token" },
    });
  await payBonuses(t.db, client);
  expect((await paymentsOf(p.worldId)).map((payment) => payment.status)).toEqual(["uncertain"]);
  await clearTokenRefusal(t.db);
});

/**
 * A client whose calls to one path wait until the test lets them go. `started` resolves when the
 * first such call arrives.
 */
function held(api: ReturnType<typeof prolific>["api"], path: RegExp) {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrived: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const client = createProlificClient({
    token: TOKEN,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      if (path.test(String(input))) {
        arrived();
        await gate;
      }
      return api.fetch(input, init);
    }) as typeof fetch,
  });
  return { client, started, release };
}

test("while Prolific sets a bonus up, the launch and the world can still be locked", async () => {
  await beats(prolific().client);
  const { api } = prolific();
  const p = await owedPair();
  const { client, started, release } = held(api, /bonus-payments\/$/);
  const running = payBonuses(t.db, client);
  await started;
  try {
    for (const table of ["launches", "worlds"] as const) {
      const id = table === "launches" ? p.launchId : p.worldId;
      await t.db.transaction(async (tx) => {
        await tx.execute(
          sql`select id from ${sql.identifier(table)} where id = ${id} for update nowait`,
        );
      });
    }
  } finally {
    release();
    await running;
  }
  await beats(client);
  expect((await paymentsOf(p.worldId)).map((payment) => payment.status)).toEqual(["paid"]);
});

test("a success that arrives after the claim was swept is noted on the uncertain payment", async () => {
  await beats(prolific().client);
  const { api } = prolific();
  const p = await owedPair();
  const { client, started, release } = held(api, /\/pay\/$/);
  const running = payBonuses(t.db, client);
  await started;
  await t.db.execute(sql`
    update payments set paying_at = clock_timestamp() - interval '3 minutes'
    where world_id = ${p.worldId}`);
  await payBonuses(t.db, prolific().client);
  expect((await paymentsOf(p.worldId)).map((payment) => payment.status)).toEqual(["uncertain"]);
  release();
  await running;
  const [late] = await paymentsOf(p.worldId);
  expect(late?.status).toBe("uncertain");
  expect(late?.problem).toBe(
    "Prolific answered that it paid, after the server had marked it uncertain",
  );
  expect((await bonusesOf(api, p))[0]?.[1].paid).toBe(1);
});

test("failed and refused payments say when, and the next try waits from then", async () => {
  await beats(prolific().client);
  const { api, client } = prolific();
  const p = await owedPair();
  api.failNext(400);
  await beats(client);
  const [failed] = await paymentsOf(p.worldId);
  expect(failed?.failedAt).toBeInstanceOf(Date);
  // Made long ago, but failed just now: it still waits.
  await t.db.execute(sql`
    update payments set created_at = created_at - interval '1 hour' where world_id = ${p.worldId}`);
  await beats(client);
  expect(api.requests).toHaveLength(1);
  await minutesPass(p.worldId, 11);
  await beats(client);
  expect((await paymentsOf(p.worldId)).map((payment) => payment.status)).toEqual([
    "failed",
    "paid",
  ]);
});

test("an unexpected error after Prolific set it up is a failed try, not a call every beat", async () => {
  await beats(prolific().client);
  const { api, client } = prolific();
  const p = await owedPair();
  // A cost the database refuses, so the transaction rolls back after the call.
  const broken: ProlificClient = {
    ...client,
    setUpBonus: async (...args) => ({ ...(await client.setUpBonus(...args)), totalCents: -1 }),
  };
  await beats(broken);
  const [failed, ...more] = await paymentsOf(p.worldId);
  expect(more).toHaveLength(0);
  expect(failed?.status).toBe("failed");
  expect(failed?.problem).toBe("internal error");
  expect(failed?.failedAt).toBeInstanceOf(Date);
  const rows = await t.db.select().from(ledger).where(eq(ledger.worldId, p.worldId));
  expect(rows.every((row) => row.paymentId === null)).toBe(true);
  expect((await eventsOf(p.worldId)).map((e) => e.type)).toEqual(["payment.failed"]);
  expect(api.requests).toHaveLength(1);
  await beats(broken);
  expect(api.requests).toHaveLength(1);
});

test("a payer told to stop finishes the world it's on and starts no other", async () => {
  await beats(prolific().client);
  const { api, client } = prolific();
  const p = await owedPair();
  const q = await owedPair();
  await payBonuses(t.db, client, () => api.requests.length > 0);
  expect(api.requests).toHaveLength(1);
  const made = [...(await paymentsOf(p.worldId)), ...(await paymentsOf(q.worldId))];
  expect(made.map((payment) => payment.status)).toEqual(["set-up"]);
  await beats(client);
});

test("a server copy starting clears a refused token", async () => {
  await t.db
    .insert(prolificStatus)
    .values({ tokenRefusedAt: sql`clock_timestamp()`, problem: "Prolific refused the token" })
    .onConflictDoUpdate({
      target: prolificStatus.key,
      set: { tokenRefusedAt: sql`clock_timestamp()`, problem: "Prolific refused the token" },
    });
  const copy = await startServer({ port: 0, databaseUrl: t.url, prolific: null });
  await copy.close();
  const [status] = await t.db.select().from(prolificStatus);
  expect(status?.tokenRefusedAt).toBeNull();
});

test("with no client, nothing is paid", async () => {
  const p = await owedPair();
  expect(await payBonuses(t.db, null)).toBe(0);
  expect(await paymentsOf(p.worldId)).toHaveLength(0);
});

/** Starts a copy with these settings, owes a pair, and says what it logged and paid. */
async function serverWith(env: Record<string, string | undefined>) {
  const keys = ["PROLIFIC_TOKEN", "PROLIFIC_API_URL", "NODE_ENV"];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) {
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  const from = logged.length;
  try {
    const copy = await startServer({ port: 0, databaseUrl: t.url, sweepMs: 20 });
    try {
      const p = await owedPair();
      await new Promise((resolve) => setTimeout(resolve, 400));
      return { logged: logged.slice(from), payments: await paymentsOf(p.worldId) };
    } finally {
      await copy.close();
    }
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test("a server with no PROLIFIC_TOKEN pays nothing, and says payments are off", async () => {
  const { logged: said, payments: made } = await serverWith({ NODE_ENV: "development" });
  expect(made).toHaveLength(0);
  expect(said).toContain("Prolific payments: off");
});

test("outside production, a token with no PROLIFIC_API_URL pays nothing", async () => {
  const { logged: said, payments: made } = await serverWith({
    PROLIFIC_TOKEN: TOKEN,
    NODE_ENV: "development",
  });
  expect(made).toHaveLength(0);
  expect(said).toContain(
    "Prolific payments: off (only in production, or with PROLIFIC_API_URL for a stand-in)",
  );
});

test("with PROLIFIC_API_URL, the server pays through the stand-in there", async () => {
  await beats(prolific().client);
  const served = await serveStandInProlificApi({ token: TOKEN });
  try {
    const { logged: said, payments: made } = await serverWith({
      PROLIFIC_TOKEN: TOKEN,
      PROLIFIC_API_URL: served.url,
      NODE_ENV: "development",
    });
    expect(said).toContain("Prolific payments: on");
    expect(made.map((payment) => payment.status)).toEqual(["paid"]);
  } finally {
    await served.close();
  }
});

test("payment events carry ids, cents, statuses and problems only", async () => {
  const { api, client } = prolific();
  const p = await owedPair();
  await setUpBonuses(t.db, client);
  api.failNext(500);
  await paySetUp(t.db, client);
  const recorded = await eventsOf(p.worldId);
  expect(recorded).toHaveLength(2);
  const allowed = ["amountCents", "paymentId", "problem", "status", "totalCents", "worldId"];
  for (const event of recorded) {
    for (const key of Object.keys(event.payload as object)) expect(allowed).toContain(key);
  }
});
