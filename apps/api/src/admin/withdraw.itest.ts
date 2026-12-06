import { addResearcherToTeam, setUpTeam } from "@eutropia/accounts";
import { events, participants, studies } from "@eutropia/db";
import { type TestDb, withTestDb } from "@eutropia/db/testing";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { finishPeople, makePair, type Pair } from "../bonuses/test-pairs.ts";
import { startServer } from "../server.ts";

let t: TestDb;
let url: string;
let close: () => Promise<void>;
const cookies: Record<string, string> = {};
let lab: string;
let other: string;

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
  if (vic.status !== "added") throw new Error("expected a member");
  cookies.ada = await signIn("ada@example.org", ada.password);
  cookies.vic = await signIn("vic@example.org", vic.password);
  cookies.oz = await signIn("oz@example.org", oz.password);
});
afterAll(async () => {
  await close();
  await t.close();
});

async function pairOf(teamId: string): Promise<Pair> {
  const p = await makePair(t.db, { noBonuses: true });
  await t.db.update(studies).set({ teamId }).where(eq(studies.id, p.launch.studyId));
  return p;
}

const withdraw = (id: string, who?: string, type = "application/json") =>
  fetch(`${url}/admin/participants/${id}/withdraw`, {
    method: "POST",
    headers: { "content-type": type, ...(who ? { cookie: cookies[who] ?? "" } : {}) },
    body: "{}",
  });

test("an owner withdraws someone whose session is over; asking again says so", async () => {
  const p = await pairOf(lab);
  await finishPeople(t.db, p.person("a"));
  const first = await withdraw(p.person("a"), "ada");
  expect(first.status).toBe(200);
  expect(await first.json()).toEqual({ status: "asked" });
  expect(await (await withdraw(p.person("a"), "ada")).json()).toEqual({
    status: "already-asked",
  });
  const [person] = await t.db
    .select({ by: participants.withdrawAskedBy })
    .from(participants)
    .where(eq(participants.id, p.person("a")));
  expect(person?.by).toBe("ada@example.org");
  const asked = await t.db
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.type, "withdrawal.asked"), eq(events.participantId, p.person("a"))));
  expect(asked).toEqual([{ payload: { participantId: p.person("a"), by: "ada@example.org" } }]);
});

test("not while their session is going: 409, and nothing is asked", async () => {
  const p = await pairOf(lab);
  const response = await withdraw(p.person("a"), "ada");
  expect(response.status).toBe(409);
  const [person] = await t.db
    .select({ at: participants.withdrawAskedAt })
    .from(participants)
    .where(eq(participants.id, p.person("a")));
  expect(person?.at).toBeNull();
});

test("nobody signed in, a viewer, another team, an unknown id, and a form are all refused", async () => {
  const p = await pairOf(lab);
  await finishPeople(t.db, p.person("a"));
  expect((await withdraw(p.person("a"))).status).toBe(401);
  expect((await withdraw(p.person("a"), "vic")).status).toBe(403);
  expect((await withdraw(p.person("a"), "oz")).status).toBe(404);
  expect((await withdraw(crypto.randomUUID(), "ada")).status).toBe(404);
  expect((await withdraw("not-an-id", "ada")).status).toBe(404);
  expect((await withdraw(p.person("a"), "ada", "text/plain")).status).toBe(415);
  const theirs = await pairOf(other);
  await finishPeople(t.db, theirs.person("a"));
  expect((await withdraw(theirs.person("a"), "ada")).status).toBe(404);
  const [person] = await t.db
    .select({ at: participants.withdrawAskedAt })
    .from(participants)
    .where(eq(participants.id, p.person("a")));
  expect(person?.at).toBeNull();
});
