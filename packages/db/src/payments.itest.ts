import path from "node:path";
import { loadStudy } from "@eutropia/study-files";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { pausePayments, resumePayments } from "./launches.ts";
import { settlePayment } from "./payments.ts";
import {
  draws,
  events,
  launches,
  ledger,
  participants,
  payments,
  prolificStatus,
} from "./schema.ts";
import { createWorld, importStudy } from "./studies.ts";
import { type TestDb, testTeam, withTestDb } from "./testing.ts";

const examples = path.resolve(import.meta.dirname, "../../../studies/examples");

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

async function setup() {
  const loaded = await loadStudy(path.join(examples, "map-task"));
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const { versionId, studyId } = await importStudy(t.db, loaded.study, await testTeam(t.db));
  const [launch] = await t.db
    .insert(launches)
    .values({
      studyId,
      versionId,
      code: `code-${Math.random()}`,
      seed: 1,
      openedBy: "a test",
      closedAt: new Date(),
    })
    .returning({ id: launches.id });
  const world = await createWorld(t.db, versionId);
  const [person] = await t.db.insert(participants).values({}).returning({ id: participants.id });
  const seat = world.seats[0];
  if (!launch || !person || !seat) throw new Error("Setup failed.");
  return { launchId: launch.id, worldId: world.worldId, seatId: seat.seatId, personId: person.id };
}

test("a world is held to one live payment, and a refused one doesn't count", async () => {
  const { launchId, worldId } = await setup();
  const make = (status: string) =>
    t.db.insert(payments).values({ launchId, worldId, amountCents: 150, status });

  await make("refused");
  await make("set-up");
  // A second live payment for the world is refused.
  await expect(make("paying")).rejects.toThrow();
  await expect(make("paid")).rejects.toThrow();
  // Several refused or failed ones are fine.
  await make("failed");
  await make("refused");
  // A status that isn't one of the six is refused.
  await expect(make("lost")).rejects.toThrow();
});

test("the ledger holds one row for each person and reason", async () => {
  const { launchId, worldId, seatId, personId } = await setup();
  const [draw] = await t.db
    .insert(draws)
    .values({ worldId, stageKey: "judge-2", seatId })
    .returning({ id: draws.id });
  if (!draw) throw new Error("No draw.");
  const row = {
    launchId,
    worldId,
    participantId: personId,
    reason: "money:judge-2",
    drawId: draw.id,
  };
  await t.db.insert(ledger).values({ ...row, amountCents: 100 });
  await expect(t.db.insert(ledger).values({ ...row, amountCents: 100 })).rejects.toThrow();
  await expect(
    t.db.insert(ledger).values({ ...row, reason: "money:judge-3", amountCents: -1 }),
  ).rejects.toThrow();
  // A world's stage is drawn once.
  await expect(
    t.db.insert(draws).values({ worldId, stageKey: "judge-2", seatId }),
  ).rejects.toThrow();
});

test("a payment's amounts can't be negative, and a problem is at most 500 characters", async () => {
  const { launchId, worldId } = await setup();
  const base = { launchId, worldId, amountCents: 150, status: "failed" };
  await expect(t.db.insert(payments).values({ ...base, amountCents: -1 })).rejects.toThrow();
  await expect(t.db.insert(payments).values({ ...base, totalCents: -1 })).rejects.toThrow();
  await expect(
    t.db.insert(payments).values({ ...base, problem: "x".repeat(501) }),
  ).rejects.toThrow();
  await t.db.insert(payments).values({ ...base, totalCents: 0, problem: "x".repeat(500) });
  await expect(t.db.insert(prolificStatus).values({ problem: "x".repeat(501) })).rejects.toThrow();
  await t.db.insert(prolificStatus).values({ problem: "x".repeat(500) });
});

/** A payment of the status given, with two ledger rows linked to it. */
async function paymentWithRows(status: string) {
  const { launchId, worldId, seatId, personId } = await setup();
  const [draw] = await t.db
    .insert(draws)
    .values({ worldId, stageKey: "judge-1", seatId })
    .returning({ id: draws.id });
  if (!draw) throw new Error("No draw.");
  const [payment] = await t.db
    .insert(payments)
    .values({
      launchId,
      worldId,
      amountCents: 50,
      totalCents: 60,
      status,
      prolificBonusId: `bonus${crypto.randomUUID().replaceAll("-", "")}`,
      problem: status === "uncertain" ? "Prolific answered 500 when paying the bonus" : null,
    })
    .returning();
  if (!payment) throw new Error("No payment.");
  for (const [reason, cents] of [
    ["money:judge-1", 30],
    ["money:judge-2", 20],
  ] as const) {
    await t.db.insert(ledger).values({
      launchId,
      worldId,
      participantId: personId,
      reason,
      amountCents: cents,
      drawId: draw.id,
      paymentId: payment.id,
    });
  }
  return { launchId, worldId, payment };
}

const settledEvents = (paymentId: string) =>
  t.db
    .select({ payload: events.payload, worldId: events.worldId })
    .from(events)
    .where(
      and(
        eq(events.type, "payment.settled"),
        sql`${events.payload} ->> 'paymentId' = ${paymentId}`,
      ),
    );

test("an uncertain payment settled as paid is paid, by whom, and its rows stay with it", async () => {
  const { worldId, payment } = await paymentWithRows("uncertain");
  const settled = await settlePayment(t.db, payment.id, "paid", "ada@example.org");
  expect(settled).toMatchObject({ id: payment.id, status: "paid", settledBy: "ada@example.org" });
  const [row] = await t.db.select().from(payments).where(eq(payments.id, payment.id));
  expect(row?.status).toBe("paid");
  expect(row?.paidAt).toBeInstanceOf(Date);
  expect(row?.failedAt).toBeNull();
  expect(row?.settledBy).toBe("ada@example.org");
  expect(await t.db.$count(ledger, eq(ledger.paymentId, payment.id))).toBe(2);
  expect(await settledEvents(payment.id)).toEqual([
    {
      worldId,
      payload: {
        paymentId: payment.id,
        worldId,
        status: "paid",
        amountCents: 50,
        totalCents: 60,
        problem: "Prolific answered 500 when paying the bonus",
        by: "ada@example.org",
        as: "paid",
      },
    },
  ]);
});

test("an uncertain payment settled as not paid fails, and its rows are free to be paid again", async () => {
  const { worldId, payment } = await paymentWithRows("uncertain");
  const settled = await settlePayment(t.db, payment.id, "not-paid", "command line");
  expect(settled).toMatchObject({ status: "failed", settledBy: "command line" });
  const [row] = await t.db.select().from(payments).where(eq(payments.id, payment.id));
  expect(row?.status).toBe("failed");
  expect(row?.failedAt).toBeInstanceOf(Date);
  expect(row?.paidAt).toBeNull();
  expect(await t.db.$count(ledger, eq(ledger.paymentId, payment.id))).toBe(0);
  expect(await t.db.$count(ledger, eq(ledger.worldId, worldId))).toBe(2);
  const logged = await settledEvents(payment.id);
  expect(logged.map((event) => event.payload)).toEqual([
    expect.objectContaining({ status: "failed", by: "command line", as: "not-paid" }),
  ]);
  // The world can have a live payment again.
  await t.db
    .insert(payments)
    .values({ launchId: row?.launchId ?? "", worldId, amountCents: 50, status: "set-up" });
});

test("only an uncertain payment can be settled, and a refusal changes nothing", async () => {
  for (const status of ["set-up", "paying", "paid", "failed", "refused"]) {
    const { payment } = await paymentWithRows(status);
    await expect(settlePayment(t.db, payment.id, "paid", "a test")).rejects.toThrow(
      `Payment ${payment.id} is ${status}. Only an uncertain payment can be settled.`,
    );
    const [row] = await t.db.select().from(payments).where(eq(payments.id, payment.id));
    expect(row?.status).toBe(status);
    expect(row?.settledBy).toBeNull();
    expect(await t.db.$count(ledger, eq(ledger.paymentId, payment.id))).toBe(2);
    expect(await settledEvents(payment.id)).toEqual([]);
  }
  // Settled once, it isn't uncertain any more.
  const { payment } = await paymentWithRows("uncertain");
  await settlePayment(t.db, payment.id, "paid", "a test");
  await expect(settlePayment(t.db, payment.id, "not-paid", "a test")).rejects.toThrow(
    "is paid. Only an uncertain payment can be settled.",
  );
  await expect(settlePayment(t.db, crypto.randomUUID(), "paid", "a test")).rejects.toThrow(
    "There's no payment",
  );
});

const switchEvents = (launchId: string) =>
  t.db
    .select({ type: events.type, payload: events.payload })
    .from(events)
    .where(sql`${events.type} in ('payments.paused', 'payments.resumed')
      and ${events.payload} ->> 'launchId' = ${launchId}`)
    .orderBy(events.id);

test("payments pause and resume once each, by whom, and a repeat does nothing", async () => {
  const { launchId } = await setup();
  const launch = async () =>
    (await t.db.select().from(launches).where(eq(launches.id, launchId)))[0];

  expect(await resumePayments(t.db, launchId, "eve@example.org")).toBe("not-paused");
  expect(await pausePayments(t.db, launchId, "ada@example.org")).toBe("paused");
  const paused = await launch();
  expect(paused?.paymentsPausedAt).toBeInstanceOf(Date);
  expect(paused?.paymentsPausedBy).toBe("ada@example.org");

  // A second pause keeps the first one's time and name, and records nothing.
  expect(await pausePayments(t.db, launchId, "eve@example.org")).toBe("already-paused");
  expect(await launch()).toMatchObject({
    paymentsPausedAt: paused?.paymentsPausedAt,
    paymentsPausedBy: "ada@example.org",
  });

  expect(await resumePayments(t.db, launchId, "eve@example.org")).toBe("resumed");
  expect(await launch()).toMatchObject({ paymentsPausedAt: null, paymentsPausedBy: null });
  expect(await resumePayments(t.db, launchId, "eve@example.org")).toBe("not-paused");

  expect(await switchEvents(launchId)).toEqual([
    { type: "payments.paused", payload: { launchId, by: "ada@example.org" } },
    { type: "payments.resumed", payload: { launchId, by: "eve@example.org" } },
  ]);
  await expect(pausePayments(t.db, crypto.randomUUID(), "a test")).rejects.toThrow(
    "There's no launch",
  );
});
