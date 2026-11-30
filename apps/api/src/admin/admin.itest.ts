import { addResearcherToTeam, setUpTeam } from "@eutropia/accounts";
import { researcherSessions } from "@eutropia/db";
import { type TestDb, withTestDb } from "@eutropia/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "../server.ts";
import { RESEARCHER_COOKIE } from "./session.ts";

let t: TestDb;
let url: string;
let close: () => Promise<void>;
let adaPassword: string;
const said: string[] = [];

beforeAll(async () => {
  for (const method of ["log", "error", "warn", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
      said.push(parts.map(String).join(" "));
    });
  }
  t = await withTestDb();
  // Whatever a developer's own .env says, this is how it runs anywhere but their machine.
  vi.stubEnv("NODE_ENV", "production");
  const server = await startServer({ port: 0, databaseUrl: t.url });
  url = `http://127.0.0.1:${server.port}`;
  close = server.close;
  const made = await setUpTeam(t.db, {
    teamName: "Social Design Lab",
    slug: "sdl",
    email: "ada@example.org",
    name: "Ada",
  });
  adaPassword = made.password ?? "";
});
afterAll(async () => {
  await close();
  await t.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function login(email: string, password: string): Promise<Response> {
  return fetch(`${url}/admin/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
}

/** The cookie a response set, as a browser would send it back. */
function cookieOf(response: Response): string {
  const set = response.headers.get("set-cookie") ?? "";
  return set.split(";")[0] ?? "";
}

const me = (cookie: string) => fetch(`${url}/admin/me`, { headers: { cookie } });

test("signing in sets a cookie a page's scripts can't read", async () => {
  const response = await login("Ada@Example.org", adaPassword);
  expect(response.status).toBe(200);
  const set = response.headers.get("set-cookie") ?? "";
  expect(set).toContain(`${RESEARCHER_COOKIE}=`);
  expect(set).toContain("HttpOnly");
  expect(set).toContain("SameSite=Lax");
  expect(set).toContain("Path=/");
  // Outside development, it's only ever sent over https.
  expect(set).toContain("Secure");
  expect(await response.json()).toEqual({ ok: true });
});

test("who am I: the name, the email, and each team with the role in it", async () => {
  const cookie = cookieOf(await login("ada@example.org", adaPassword));
  const response = await me(cookie);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    name: "Ada",
    email: "ada@example.org",
    operator: false,
    teams: [{ id: expect.any(String), name: "Social Design Lab", slug: "sdl", role: "owner" }],
  });
});

test("with no cookie, or one that was never given out, nobody is signed in", async () => {
  expect((await me("")).status).toBe(401);
  expect((await me(`${RESEARCHER_COOKIE}=made-up`)).status).toBe(401);
});

test("a wrong password and an unknown email get the same answer", async () => {
  const wrong = await login("ada@example.org", "not-the-password");
  const unknown = await login("nobody@example.org", "not-the-password");
  expect(wrong.status).toBe(401);
  expect(unknown.status).toBe(401);
  expect(wrong.headers.get("set-cookie")).toBeNull();
  const body = await wrong.json();
  expect(body).toEqual({ error: "That email or password isn't right." });
  expect(await unknown.json()).toEqual(body);
});

test("something that isn't an email and a password is refused before anything is looked up", async () => {
  const response = await fetch(`${url}/admin/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "ada@example.org" }),
  });
  expect(response.status).toBe(400);
  const long = await login("ada@example.org", "x".repeat(2000));
  expect(long.status).toBe(400);
});

test("the eleventh try in a minute is refused, even with the right password", async () => {
  const made = await addResearcherToTeam(t.db, {
    teamSlug: "sdl",
    email: "bo@example.org",
    name: "Bo",
    role: "editor",
  });
  const password = made.status === "added" ? (made.password ?? "") : "";
  for (let i = 0; i < 10; i++) {
    expect((await login("bo@example.org", "a-guess")).status).toBe(401);
  }
  // Counted by email however it's typed.
  const eleventh = await login("BO@example.org", password);
  expect(eleventh.status).toBe(429);
  expect(eleventh.headers.get("set-cookie")).toBeNull();
  // Someone else, from the same address, isn't shut out.
  expect((await login("ada@example.org", adaPassword)).status).toBe(200);
});

test("a session that has run out is no session", async () => {
  const cookie = cookieOf(await login("ada@example.org", adaPassword));
  expect((await me(cookie)).status).toBe(200);
  await t.db.update(researcherSessions).set({ expiresAt: sql`now() - interval '1 second'` });
  expect((await me(cookie)).status).toBe(401);
});

test("a session lasts fourteen days", async () => {
  await login("ada@example.org", adaPassword);
  const [row] = await t.db.execute<{ days: number }>(
    sql`select extract(epoch from max(expires_at) - now()) / 86400 as days from researcher_sessions`,
  );
  expect(Number(row?.days)).toBeGreaterThan(13.9);
  expect(Number(row?.days)).toBeLessThanOrEqual(14);
});

test("after signing out, the old cookie doesn't work", async () => {
  const cookie = cookieOf(await login("ada@example.org", adaPassword));
  const out = await fetch(`${url}/admin/logout`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: "{}",
  });
  expect(out.status).toBe(200);
  expect(out.headers.get("set-cookie")).toContain(`${RESEARCHER_COOKIE}=;`);
  expect((await me(cookie)).status).toBe(401);
});

test("only the hash of a session's token is stored", async () => {
  const cookie = cookieOf(await login("ada@example.org", adaPassword));
  const token = cookie.split("=")[1] ?? "";
  expect(token.length).toBeGreaterThanOrEqual(32);
  const stored = await t.db.select().from(researcherSessions);
  expect(stored.some((row) => row.tokenHash === token)).toBe(false);
});

test("no password or session token was written to the server's log", async () => {
  const cookie = cookieOf(await login("ada@example.org", adaPassword));
  const token = cookie.split("=")[1] ?? "";
  const everything = said.join("\n");
  expect(everything).not.toContain(adaPassword);
  expect(everything).not.toContain(token);
  expect(everything).not.toContain("not-the-password");
});

test("in development the cookie works without https", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const local = await startServer({ port: 0, databaseUrl: t.url });
  try {
    const response = await fetch(`http://127.0.0.1:${local.port}/admin/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@example.org", password: adaPassword }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).not.toContain("Secure");
  } finally {
    await local.close();
    vi.stubEnv("NODE_ENV", "production");
  }
});

test("signing in and out are refused unless the request says it's JSON", async () => {
  // A form on another site can post text, but can't claim to be JSON without the browser first
  // asking this server, which says no. So this stops another site signing a researcher's
  // browser in to an account of its own choosing.
  const asText = await fetch(`${url}/admin/login`, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: JSON.stringify({ email: "ada@example.org", password: adaPassword }),
  });
  expect(asText.status).toBe(415);
  expect(asText.headers.get("set-cookie")).toBeNull();

  const cookie = cookieOf(await login("ada@example.org", adaPassword));
  const out = await fetch(`${url}/admin/logout`, { method: "POST", headers: { cookie } });
  expect(out.status).toBe(415);
  expect((await me(cookie)).status).toBe(200);
});
