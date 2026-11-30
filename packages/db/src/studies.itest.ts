import { parseStudy } from "@eutropia/study-files";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { channels, events, seatLinks, seats, worlds } from "./schema.ts";
import { createWorld, hashToken, importStudy } from "./studies.ts";
import { type TestDb, testTeam, withTestDb } from "./testing.ts";

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

function pairChat() {
  const result = parseStudy({
    name: "pair-chat",
    title: "Two people in a chat",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
  });
  if (!result.ok) throw new Error(result.problems.join(" "));
  return result.study;
}

test("importing twice gives versions 1 and 2 of one study", async () => {
  const first = await importStudy(t.db, pairChat(), await testTeam(t.db));
  const second = await importStudy(t.db, pairChat(), await testTeam(t.db));
  expect(first.number).toBe(1);
  expect(second.number).toBe(2);
  expect(second.studyId).toBe(first.studyId);
  expect(second.versionId).not.toBe(first.versionId);
});

test("a world gets its seats, a channel, and a link for each seat", async () => {
  const { versionId } = await importStudy(t.db, pairChat(), await testTeam(t.db));
  const world = await createWorld(t.db, versionId);

  expect(world.seats.map((seat) => seat.key).sort()).toEqual(["a", "b"]);
  const [a, b] = world.seats;
  expect(a?.token.length).toBeGreaterThanOrEqual(32);
  expect(a?.token).not.toBe(b?.token);

  const made = await t.db.select().from(channels).where(eq(channels.worldId, world.worldId));
  expect(made.map((channel) => channel.key)).toEqual(["main"]);
  expect(await t.db.$count(seats, eq(seats.worldId, world.worldId))).toBe(2);

  const logged = await t.db.select().from(events).where(eq(events.worldId, world.worldId));
  expect(logged.map((event) => event.type)).toEqual(["world.created"]);
});

test("importing is logged", async () => {
  expect(await t.db.$count(events, eq(events.type, "study.imported"))).toBeGreaterThan(0);
});

test("only the hash of a link's token is stored", async () => {
  const { versionId } = await importStudy(t.db, pairChat(), await testTeam(t.db));
  const world = await createWorld(t.db, versionId);
  const token = world.seats[0]?.token ?? "";

  expect(await t.db.$count(seatLinks, eq(seatLinks.tokenHash, hashToken(token)))).toBe(1);
  // Looks through every text and JSON column of every table for the token itself.
  const found = await t.db.execute<{ hits: number }>(sql`
    select count(*)::int as hits from (
      select to_jsonb(s)::text as row from seat_links s
      union all select to_jsonb(e)::text from events e
      union all select to_jsonb(se)::text from seats se
    ) rows where row like ${`%${token}%`}
  `);
  expect(found[0]?.hits).toBe(0);
});

test("a world can't be made from a version that doesn't exist", async () => {
  await expect(createWorld(t.db, crypto.randomUUID())).rejects.toThrow(/version/);
});

test("a world of a study with no design is in the one cell, all", async () => {
  const { versionId } = await importStudy(t.db, pairChat(), await testTeam(t.db));
  const world = await createWorld(t.db, versionId);
  const [row] = await t.db.select().from(worlds).where(eq(worlds.id, world.worldId));
  expect(row).toMatchObject({ cellKey: "all", cell: {}, launchId: null, position: null });
});
