import { addResearcherToTeam, setUpTeam } from "@eutropia/accounts";
import { events, launches, payments, prolificStatus, studies } from "@eutropia/db";
import { type TestDb, withTestDb } from "@eutropia/db/testing";
import { createProlificClient } from "@eutropia/recruit";
import { standInProlificApi } from "@eutropia/recruit/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer } from "../server.ts";
import { oweBonuses } from "./ledger.ts";
import { OVER_THE_CAP, payBonuses, paySetUp, setUpBonuses } from "./pay.ts";
import { answerMoney, finishPeople, type Launch, makePair, type Pair } from "./test-pairs.ts";

const TOKEN = "a-monitor-token-5e1f";

let t: TestDb;
let url: string;
let close: () => Promise<void>;
const cookies: Record<string, string> = {};
let lab: string;
let other: string;
const api = standInProlificApi({ token: TOKEN });
const client = createProlificClient({ token: TOKEN, fetch: api.fetch });

async function signIn(email: string, password: string | null): Promise<string> {
  const response = await fetch(`${url}/admin/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  expect(response.status).toBe(200);
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

beforeAll(async () => {
  t = await withTestDb();
  // The server pays nothing by itself here: each test runs the payer when it wants to.
  const server = await startServer({
    port: 0,
    databaseUrl: t.url,
    secureCookies: false,
    prolific: null,
  });
  url = `http://127.0.0.1:${server.port}`;
  close = server.close;
  const ada = await setUpTeam(t.db, {
    teamName: "Lab",
    slug: "lab",
    email: "ada@example.org",
    name: "Ada",
  });
  lab = ada.teamId;
  const eve = await addResearcherToTeam(t.db, {
    teamSlug: "lab",
    email: "eve@example.org",
    name: "Eve",
    role: "editor",
  });
  const vic = await addResearcherToTeam(t.db, {
    teamSlug: "lab",
    email: "vic@example.org",
    name: "Vic",
    role: "viewer",
  });
  const oz = await setUpTeam(t.db, {
    teamName: "Other",
    slug: "other",
    email: "oz@example.org",
    name: "Oz",
  });
  other = oz.teamId;
  if (eve.status !== "added" || vic.status !== "added") throw new Error("expected members");
  cookies.ada = await signIn("ada@example.org", ada.password);
  cookies.eve = await signIn("eve@example.org", eve.password);
  cookies.vic = await signIn("vic@example.org", vic.password);
  cookies.oz = await signIn("oz@example.org", oz.password);
});
afterAll(async () => {
  await close();
  await t.close();
});

/** Gives a launch's study to a team, so its researchers can see it. */
async function giveTo(teamId: string, launch: Launch) {
  await t.db.update(studies).set({ teamId }).where(eq(studies.id, launch.studyId));
}

/** A pair that finished, with what they're owed in the ledger: 200 cents between them. */
async function owedPair(options: Parameters<typeof makePair>[1] = {}): Promise<Pair> {
  const p = await makePair(t.db, options);
  await answerMoney(t.db, p, ["a", "b"]);
  await finishPeople(t.db, p.person("a"), p.person("b"));
  for (let i = 0; i < 10; i++) {
    if ((await oweBonuses(t.db)) === 0) break;
  }
  return p;
}

const get = (path: string, who?: string) =>
  fetch(`${url}${path}`, { headers: who ? { cookie: cookies[who] ?? "" } : {} });

const post = (path: string, who?: string, type = "application/json") =>
  fetch(`${url}${path}`, {
    method: "POST",
    headers: { "content-type": type, ...(who ? { cookie: cookies[who] ?? "" } : {}) },
    body: "{}",
  });

interface Bonuses {
  owedCents: number;
  paidCents: number;
  waitingCents: number;
  spentCents: number;
  capCents: number;
  paused: { at: string; by: string } | null;
  tokenRefusedAt: string | null;
  attention: {
    paymentId: string;
    world: number | null;
    status: string;
    problem: string | null;
    tries: number;
    at: string;
  }[];
}

async function bonusesOf(launchId: string, who = "vic"): Promise<Bonuses | null> {
  const response = await get(`/admin/launches/${launchId}/monitor`, who);
  expect(response.status).toBe(200);
  return ((await response.json()) as { bonuses: Bonuses | null }).bonuses;
}

test("a study without bonuses shows no bonuses on the monitor", async () => {
  const p = await makePair(t.db, { noBonuses: true });
  await giveTo(lab, p.launch);
  expect(await bonusesOf(p.launchId)).toBeNull();
});

test("the monitor's bonuses: owed, paid, waiting, the cap, and the payments that need a person", async () => {
  // 1. Paid. The stand-in adds 10 cents of fees, so 210 is spent.
  const paid = await owedPair();
  const launch = paid.launch;
  await giveTo(lab, launch);
  for (let i = 0; i < 5; i++) if ((await payBonuses(t.db, client)) === 0) break;
  expect(
    (await t.db.select().from(payments).where(eq(payments.worldId, paid.worldId)))[0]?.status,
  ).toBe("paid");

  // 2. Uncertain: set up, then Prolific answers 500 to the pay call. 210 more counts as spent.
  const unsure = await owedPair({ launch });
  await setUpBonuses(t.db, client);
  api.failNext(500);
  await paySetUp(t.db, client);

  // 3. Failed: Prolific answers 500 to the set-up. Its rows are free again, and wait.
  const failed = await owedPair({ launch });
  api.failNext(500);
  await setUpBonuses(t.db, client);

  // 4. Refused, over the cap; its rows wait too. 5. Owed, and not yet tried.
  const refused = await owedPair({ launch });
  await t.db.insert(payments).values({
    launchId: launch.launchId,
    worldId: refused.worldId,
    amountCents: 200,
    status: "refused",
    problem: OVER_THE_CAP,
    failedAt: sql`clock_timestamp()`,
  });
  await owedPair({ launch });

  const shown = await bonusesOf(launch.launchId);
  expect(shown).toMatchObject({
    owedCents: 1000,
    paidCents: 200,
    waitingCents: 600,
    spentCents: 420,
    capCents: 15000,
    paused: null,
    tokenRefusedAt: null,
  });
  const byWorld = new Map(
    (
      await t.db
        .select({ id: payments.id, worldId: payments.worldId, status: payments.status })
        .from(payments)
        .where(eq(payments.launchId, launch.launchId))
    ).map((row) => [`${row.worldId}:${row.status}`, row.id]),
  );
  expect(shown?.attention.map((row) => [row.status, row.world, row.tries, row.paymentId])).toEqual([
    ["refused", 3, 1, byWorld.get(`${refused.worldId}:refused`)],
    ["failed", 2, 1, byWorld.get(`${failed.worldId}:failed`)],
    ["uncertain", 1, 0, byWorld.get(`${unsure.worldId}:uncertain`)],
  ]);
  expect(shown?.attention[0]?.problem).toBe(OVER_THE_CAP);
  expect(shown?.attention[1]?.problem).toMatch(/^Prolific answered 500 when setting up/);
  expect(shown?.attention[2]?.problem).toMatch(/^Prolific answered 500 when paying/);
  for (const row of shown?.attention ?? []) expect(Number.isNaN(Date.parse(row.at))).toBe(false);
  // The token is nowhere in what the monitor sends.
  const raw = await (await get(`/admin/launches/${launch.launchId}/monitor`, "ada")).text();
  expect(raw).not.toContain(TOKEN);

  // Paused, by whom and since when; and Prolific's refusal of the token, for every copy.
  expect((await post(`/admin/launches/${launch.launchId}/payments/pause`, "ada")).status).toBe(200);
  await t.db
    .insert(prolificStatus)
    .values({ tokenRefusedAt: sql`clock_timestamp()`, problem: "Prolific refused the token" });
  const now = await bonusesOf(launch.launchId);
  expect(now?.paused?.by).toBe("ada@example.org");
  expect(Number.isNaN(Date.parse(now?.paused?.at ?? ""))).toBe(false);
  expect(Number.isNaN(Date.parse(now?.tokenRefusedAt ?? ""))).toBe(false);
  await t.db.delete(prolificStatus);
  await post(`/admin/launches/${launch.launchId}/payments/resume`, "ada");
});

test("an owner or editor pauses and resumes a launch's payments; a viewer, a stranger and a form can't", async () => {
  const p = await makePair(t.db);
  await giveTo(lab, p.launch);
  const theirs = await makePair(t.db);
  await giveTo(other, theirs.launch);
  const pause = `/admin/launches/${p.launchId}/payments/pause`;
  const resume = `/admin/launches/${p.launchId}/payments/resume`;
  const pausedBy = async () =>
    (await t.db.select().from(launches).where(eq(launches.id, p.launchId)))[0]?.paymentsPausedBy;

  expect((await post(pause)).status).toBe(401);
  expect((await post(pause, "vic")).status).toBe(403);
  expect((await post(resume, "vic")).status).toBe(403);
  expect((await post(`/admin/launches/${theirs.launchId}/payments/pause`, "ada")).status).toBe(404);
  expect((await post("/admin/launches/not-an-id/payments/pause", "ada")).status).toBe(404);
  // A form on another site can only send plain text or form data.
  expect((await post(pause, "ada", "text/plain")).status).toBe(415);
  expect((await post(pause, "ada", "application/x-www-form-urlencoded")).status).toBe(415);
  expect(await pausedBy()).toBeNull();

  const first = await post(pause, "eve");
  expect(first.status).toBe(200);
  expect(await first.json()).toEqual({ status: "paused" });
  expect(await pausedBy()).toBe("eve@example.org");
  // Again: nothing changes, and nothing more is recorded.
  expect(await (await post(pause, "ada")).json()).toEqual({ status: "already-paused" });
  expect(await pausedBy()).toBe("eve@example.org");

  expect(await (await post(resume, "ada")).json()).toEqual({ status: "resumed" });
  expect(await pausedBy()).toBeNull();
  expect(await (await post(resume, "ada")).json()).toEqual({ status: "not-paused" });

  const logged = await t.db
    .select({ type: events.type, payload: events.payload })
    .from(events)
    .where(
      sql`${events.type} like 'payments.%' and ${events.payload} ->> 'launchId' = ${p.launchId}`,
    )
    .orderBy(events.id);
  expect(logged).toEqual([
    { type: "payments.paused", payload: { launchId: p.launchId, by: "eve@example.org" } },
    { type: "payments.resumed", payload: { launchId: p.launchId, by: "ada@example.org" } },
  ]);
  // The other team's launch was never touched.
  const [theirLaunch] = await t.db.select().from(launches).where(eq(launches.id, theirs.launchId));
  expect(theirLaunch?.paymentsPausedAt).toBeNull();
});

test("the monitor marks a simulated launch, in its list and its own view", async () => {
  const p = await makePair(t.db, { simulated: true, noBonuses: true });
  await giveTo(lab, p.launch);
  const view = (await (await get(`/admin/launches/${p.launchId}/monitor`, "vic")).json()) as {
    launch: { simulated: boolean };
  };
  expect(view.launch.simulated).toBe(true);
  const listed = (await (await get("/admin/launches", "vic")).json()) as {
    launches: { id: string; simulated: boolean }[];
  };
  expect(listed.launches.find((launch) => launch.id === p.launchId)?.simulated).toBe(true);
});
