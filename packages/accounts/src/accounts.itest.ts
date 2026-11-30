import { researcherSessions, researchers, teamMemberships, teams } from "@eutropia/db";
import { type TestDb, withTestDb } from "@eutropia/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  addResearcherToTeam,
  findResearcherByEmail,
  findTeam,
  resetPassword,
  roleInTeam,
  setUpTeam,
} from "./accounts.ts";
import { verifyPassword } from "./passwords.ts";

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

async function hashOf(email: string): Promise<string> {
  const [found] = await findResearcherByEmail(t.db, email);
  if (!found) throw new Error(`There's no account for ${email}.`);
  return found.passwordHash;
}

test("with no team yet, there's none to find", async () => {
  expect(await findTeam(t.db)).toBe("none");
});

test("setting up a team makes the team, its owner, and a password that works", async () => {
  const made = await setUpTeam(t.db, {
    teamName: "Social Design Lab",
    slug: "sdl",
    email: "Ada@Example.org",
    name: "Ada",
  });
  expect(made.password?.length).toBeGreaterThanOrEqual(24);
  expect(await verifyPassword(made.password ?? "", await hashOf("ada@example.org"))).toBe(true);

  const [ada] = await findResearcherByEmail(t.db, "ada@example.org");
  expect(ada?.email).toBe("ada@example.org");
  expect(await roleInTeam(t.db, ada?.id ?? "", made.teamId)).toBe("owner");
  expect(await findTeam(t.db)).toEqual({ id: made.teamId, slug: "sdl" });
});

test("someone who already has an account gets no new password, and a second membership", async () => {
  const second = await setUpTeam(t.db, {
    teamName: "Second Lab",
    slug: "second",
    email: "ADA@example.org",
    name: "Ada",
  });
  expect(second.password).toBeNull();
  expect(await t.db.$count(researchers, eq(researchers.email, "ada@example.org"))).toBe(1);
  const [ada] = await findResearcherByEmail(t.db, "ada@example.org");
  expect(await t.db.$count(teamMemberships, eq(teamMemberships.researcherId, ada?.id ?? ""))).toBe(
    2,
  );
});

test("with several teams, the team has to be named", async () => {
  expect(await findTeam(t.db)).toBe("several");
  expect(await findTeam(t.db, "second")).toMatchObject({ slug: "second" });
  expect(await findTeam(t.db, "nobody")).toBe("none");
});

test("a team's slug can't be used twice", async () => {
  await expect(
    setUpTeam(t.db, { teamName: "Copy", slug: "sdl", email: "c@example.org", name: "C" }),
  ).rejects.toThrow();
  // Nothing of the failed attempt is left behind.
  expect(await t.db.$count(teams, eq(teams.name, "Copy"))).toBe(0);
  expect(await findResearcherByEmail(t.db, "c@example.org")).toEqual([]);
});

test("adding to a team that doesn't exist says so", async () => {
  const result = await addResearcherToTeam(t.db, {
    teamSlug: "nobody",
    email: "b@example.org",
    name: "B",
    role: "editor",
  });
  expect(result).toEqual({ status: "no-team" });
});

test("adding the same person again changes their role and makes no second row", async () => {
  const request = { teamSlug: "sdl", email: "bo@example.org", name: "Bo" };
  const first = await addResearcherToTeam(t.db, { ...request, role: "viewer" });
  expect(first).toMatchObject({ status: "added" });
  const again = await addResearcherToTeam(t.db, { ...request, role: "editor" });
  expect(again).toEqual({ status: "added", password: null });

  const [bo] = await findResearcherByEmail(t.db, "bo@example.org");
  const team = await findTeam(t.db, "sdl");
  if (typeof team === "string") throw new Error("expected the team");
  expect(await roleInTeam(t.db, bo?.id ?? "", team.id)).toBe("editor");
  expect(await t.db.$count(teamMemberships, eq(teamMemberships.researcherId, bo?.id ?? ""))).toBe(
    1,
  );
});

test("a role that isn't one of the three is refused by the database", async () => {
  await expect(
    addResearcherToTeam(t.db, {
      teamSlug: "sdl",
      email: "bo@example.org",
      name: "Bo",
      role: "admin" as "owner",
    }),
  ).rejects.toThrow();
});

test("someone not on a team has no role in it", async () => {
  const [bo] = await findResearcherByEmail(t.db, "bo@example.org");
  const second = await findTeam(t.db, "second");
  if (typeof second === "string") throw new Error("expected the team");
  expect(await roleInTeam(t.db, bo?.id ?? "", second.id)).toBeNull();
});

test("a reset gives a new password, stops the old one, and signs them out everywhere", async () => {
  const made = await addResearcherToTeam(t.db, {
    teamSlug: "sdl",
    email: "cy@example.org",
    name: "Cy",
    role: "editor",
  });
  if (made.status !== "added" || !made.password) throw new Error("expected a new account");
  const [cy] = await findResearcherByEmail(t.db, "cy@example.org");
  await t.db.insert(researcherSessions).values({
    tokenHash: "a-hash",
    researcherId: cy?.id ?? "",
    expiresAt: sql`now() + interval '1 day'`,
  });

  const fresh = await resetPassword(t.db, "CY@example.org");
  expect(fresh).not.toBeNull();
  expect(fresh).not.toBe(made.password);
  const stored = await hashOf("cy@example.org");
  expect(await verifyPassword(fresh ?? "", stored)).toBe(true);
  expect(await verifyPassword(made.password, stored)).toBe(false);
  expect(
    await t.db.$count(researcherSessions, eq(researcherSessions.researcherId, cy?.id ?? "")),
  ).toBe(0);
});

test("resetting the password of nobody returns null", async () => {
  expect(await resetPassword(t.db, "nobody@example.org")).toBeNull();
});
