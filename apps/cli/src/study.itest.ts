import path from "node:path";
import { cellAt } from "@eutropia/core";
import {
  createWorld,
  events,
  importStudy,
  launches,
  launchStudy,
  ledger,
  participants,
  payments,
} from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { loadStudy } from "@eutropia/study-files";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { runStudyCommand } from "./study.ts";

const example = path.resolve(import.meta.dirname, "../../../studies/examples/map-task");

let t: TestDb;
const saved = {
  url: process.env.DATABASE_URL,
  key: process.env.ANTHROPIC_API_KEY,
  token: process.env.PROLIFIC_TOKEN,
};

beforeAll(async () => {
  t = await withTestDb();
  // The command opens its own connection, to the test's database.
  process.env.DATABASE_URL = t.url;
  // The example calls Anthropic's models; launching only checks there's a key.
  process.env.ANTHROPIC_API_KEY = "a key for a test";
  // It pays bonuses; launching only checks there's a token. Nothing here reaches Prolific.
  process.env.PROLIFIC_TOKEN = "a token for a test";
  const loaded = await loadStudy(example);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  await importStudy(t.db, loaded.study, await testTeam(t.db));
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  process.env.DATABASE_URL = saved.url;
  process.env.ANTHROPIC_API_KEY = saved.key;
  process.env.PROLIFIC_TOKEN = saved.token;
  await t.close();
});

/** Runs a command, and returns its exit code and what it printed. */
async function run(...args: string[]) {
  const printed: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown = "") => {
    printed.push(String(line));
  });
  vi.spyOn(console, "error").mockImplementation((line: unknown = "") => {
    printed.push(String(line));
  });
  const code = await runStudyCommand(args);
  vi.restoreAllMocks();
  return { code, printed };
}

/** The numbered lines of the cell list, as the cell keys in order. */
const listed = (printed: string[]) =>
  printed.flatMap((line) => /^ +\d+ {2}(\S+)$/.exec(line)?.[1] ?? []);

test("a dry run prints a seed and the first two blocks of cells, and opens nothing", async () => {
  const { code, printed } = await run("launch", "map-task", "--dry-run");
  expect(code).toBe(0);
  const seedLine = printed.find((line) => line.startsWith("Seed: "));
  const seed = Number(seedLine?.slice("Seed: ".length));
  expect(Number.isInteger(seed)).toBe(true);
  const study = await loadStudy(example);
  if (!study.ok) throw new Error("expected the example");
  expect(listed(printed)).toEqual(
    Array.from({ length: 16 }, (_, position) => cellAt(study.study, seed, position).key),
  );
  expect(printed).toContain(
    `To launch with this list: pnpm study launch map-task 1 --seed ${seed}`,
  );
  expect(await t.db.$count(launches)).toBe(0);
});

test("a dry run with a seed, and the launch with it, print the same list, and the seed is kept", async () => {
  const dry = await run("launch", "map-task", "--dry-run", "--seed", "12345");
  expect(dry.code).toBe(0);
  expect(dry.printed).toContain("Seed: 12345");
  expect(await t.db.$count(launches)).toBe(0);

  const real = await run("launch", "map-task", "--seed", "12345");
  expect(real.code).toBe(0);
  expect(real.printed).toContain("Seed: 12345");
  expect(listed(real.printed)).toEqual(listed(dry.printed));
  expect(listed(real.printed)).toHaveLength(16);
  const [launch, ...more] = await t.db.select().from(launches);
  expect(more).toEqual([]);
  expect(launch?.seed).toBe(12345);
});

test("a seed that isn't a whole number in range is refused before anything is opened", async () => {
  const { code, printed } = await run("launch", "map-task", "--dry-run", "--seed", "1.5");
  expect(code).toBe(1);
  expect(printed).toContain('A seed is a whole number from 0 to 2147483647, not "1.5".');
});

/** The open launch of the example, made by the tests above. */
async function theLaunch() {
  const [launch] = await t.db.select().from(launches);
  if (!launch) throw new Error("expected a launch from the tests above");
  return launch;
}

test("payments pause and resume, by the launch's code or id, once each", async () => {
  const launch = await theLaunch();
  const paused = await run("payments", "pause", launch.code);
  expect(paused.code).toBe(0);
  expect(paused.printed.join("\n")).toContain("paused");
  const [row] = await t.db.select().from(launches).where(eq(launches.id, launch.id));
  expect(row?.paymentsPausedBy).toBe("command line");
  expect(row?.paymentsPausedAt).toBeInstanceOf(Date);

  const again = await run("payments", "pause", launch.id);
  expect(again.code).toBe(0);
  expect(again.printed.join("\n")).toContain("already paused");

  const resumed = await run("payments", "resume", launch.id);
  expect(resumed.code).toBe(0);
  expect(resumed.printed.join("\n")).toContain("resumed");
  expect(
    (await t.db.select().from(launches).where(eq(launches.id, launch.id)))[0]?.paymentsPausedAt,
  ).toBeNull();
  expect((await run("payments", "resume", launch.code)).printed.join("\n")).toContain(
    "isn't paused",
  );

  expect(await t.db.$count(events, sql`${events.type} like 'payments.%'`)).toBe(2);
  const unknown = await run("payments", "pause", "no-such-launch");
  expect(unknown.code).toBe(1);
  expect(unknown.printed.join("\n")).toContain("There's no launch no-such-launch");
  expect((await run("payments", "stop", launch.code)).code).toBe(1);
});

/** A payment in the example's launch, uncertain unless another status is given. No ledger rows. */
async function uncertainPayment(status = "uncertain") {
  const launch = await theLaunch();
  const world = await createWorld(t.db, launch.versionId);
  const [payment] = await t.db
    .insert(payments)
    .values({
      launchId: launch.id,
      worldId: world.worldId,
      amountCents: 200,
      totalCents: 210,
      status,
      prolificBonusId: `bonus${crypto.randomUUID().replaceAll("-", "")}`,
    })
    .returning();
  if (!payment) throw new Error("expected a payment");
  return payment;
}

test("an uncertain payment is settled as paid, or as not paid with a warning", async () => {
  const one = await uncertainPayment();
  const paid = await run("payment", one.id, "--paid");
  expect(paid.code).toBe(0);
  expect(paid.printed.join("\n")).toContain(`Payment ${one.id} is settled as paid.`);
  const [row] = await t.db.select().from(payments).where(eq(payments.id, one.id));
  expect(row).toMatchObject({ status: "paid", settledBy: "command line" });

  const two = await uncertainPayment();
  const notPaid = await run("payment", two.id, "--not-paid");
  expect(notPaid.code).toBe(0);
  const said = notPaid.printed.join("\n");
  expect(said).toContain(`Payment ${two.id} is settled as not paid.`);
  // It says what that does: the platform will pay it again.
  expect(said).toContain("will pay this bonus again");
  expect(said).toContain("sure Prolific didn't pay");
  expect((await t.db.select().from(payments).where(eq(payments.id, two.id)))[0]?.status).toBe(
    "failed",
  );
  expect(await t.db.$count(ledger, eq(ledger.paymentId, two.id))).toBe(0);
});

test("settling needs one of --paid and --not-paid, and an uncertain payment", async () => {
  const one = await uncertainPayment();
  for (const args of [[], ["--paid", "--not-paid"]]) {
    const { code, printed } = await run("payment", one.id, ...args);
    expect(code).toBe(1);
    expect(printed.join("\n")).toContain("--paid or --not-paid");
  }
  const done = await uncertainPayment("paid");
  const refused = await run("payment", done.id, "--not-paid");
  expect(refused.code).toBe(1);
  expect(refused.printed.join("\n")).toContain("Only an uncertain payment can be settled.");
  expect((await t.db.select().from(payments).where(eq(payments.id, done.id)))[0]?.status).toBe(
    "paid",
  );
  const missing = await run("payment", crypto.randomUUID(), "--paid");
  expect(missing.code).toBe(1);
  expect(missing.printed.join("\n")).toContain("There's no payment");
  expect((await t.db.select().from(payments).where(eq(payments.id, one.id)))[0]?.status).toBe(
    "uncertain",
  );
});

/** A person in the example's launch, from Prolific, finished unless told otherwise. */
async function personInLaunch(pid: string, ending: "finished" | null = "finished") {
  const launch = await theLaunch();
  const [person] = await t.db
    .insert(participants)
    .values({
      launchId: launch.id,
      source: "prolific",
      externalId: pid,
      ...(ending ? { ending, endedAt: new Date() } : {}),
    })
    .returning();
  if (!person) throw new Error("expected a person");
  return person;
}

test("withdraw, by participant id or Prolific ID, once their session is over", async () => {
  const one = await personInLaunch(`pid${crypto.randomUUID().replaceAll("-", "")}`);
  const byId = await run("withdraw", one.id);
  expect(byId.code).toBe(0);
  expect(byId.printed.join("\n")).toContain("is withdrawn");
  const [row] = await t.db.select().from(participants).where(eq(participants.id, one.id));
  expect(row?.withdrawAskedBy).toBe("command line");
  expect((await run("withdraw", one.id)).printed.join("\n")).toContain("was already withdrawn");

  const pid = `pid${crypto.randomUUID().replaceAll("-", "")}`;
  const two = await personInLaunch(pid);
  expect((await run("withdraw", pid)).code).toBe(0);
  const [second] = await t.db.select().from(participants).where(eq(participants.id, two.id));
  expect(second?.withdrawAskedAt).not.toBeNull();
});

test("withdraw refuses a session still going, an unknown id, and an id that took part twice", async () => {
  const going = await personInLaunch(`pid${crypto.randomUUID().replaceAll("-", "")}`, null);
  const refused = await run("withdraw", going.id);
  expect(refused.code).toBe(1);
  expect(refused.printed.join("\n")).toContain("hasn't ended yet");

  const missing = await run("withdraw", "nobody-like-this");
  expect(missing.code).toBe(1);
  expect(missing.printed.join("\n")).toContain("There's nobody nobody-like-this");

  // Two launches' worth of the same Prolific ID: the command asks for the participant id.
  const pid = `pid${crypto.randomUUID().replaceAll("-", "")}`;
  await personInLaunch(pid);
  const loaded = await loadStudy(example);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const copy = await importStudy(
    t.db,
    { ...loaded.study, name: `map-task-copy-${crypto.randomUUID()}` },
    await testTeam(t.db),
  );
  const again = await launchStudy(t.db, { ...copy, by: "a test" });
  if (again.status !== "launched") throw new Error("expected a launch");
  await t.db.insert(participants).values({
    launchId: again.launchId,
    source: "prolific",
    externalId: pid,
    ending: "finished",
  });
  const twice = await run("withdraw", pid);
  expect(twice.code).toBe(1);
  expect(twice.printed.join("\n")).toContain("took part more than once");
});
