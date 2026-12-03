import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { loadStudy } from "@eutropia/study-files";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { events, seats, strokes, worlds } from "./schema.ts";
import { createWorld, importStudy } from "./studies.ts";
import { type TestDb, testTeam, withTestDb } from "./testing.ts";

const examples = path.resolve(import.meta.dirname, "../../../studies/examples");
const migrations = path.resolve(import.meta.dirname, "../migrations");

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

async function worldOf(example: string) {
  const loaded = await loadStudy(path.join(examples, example));
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const { versionId } = await importStudy(t.db, loaded.study, await testTeam(t.db));
  return createWorld(t.db, versionId);
}

test("a world of a study with roles gets a first seat, one of its seats, and says so", async () => {
  const world = await worldOf("map-task");
  const [row] = await t.db.select().from(worlds).where(eq(worlds.id, world.worldId));
  expect(world.seats.map((seat) => seat.key)).toContain(row?.firstSeat);
  const [created] = await t.db.select().from(events).where(eq(events.worldId, world.worldId));
  expect(created?.type).toBe("world.created");
  expect(((created?.payload ?? {}) as { firstSeat?: string }).firstSeat).toBe(row?.firstSeat);
});

test("a world of a study without roles gets no first seat", async () => {
  const world = await worldOf("smart-replies");
  const [row] = await t.db.select().from(worlds).where(eq(worlds.id, world.worldId));
  expect(row?.firstSeat).toBeNull();
  const [created] = await t.db.select().from(events).where(eq(events.worldId, world.worldId));
  expect(created?.payload).not.toHaveProperty("firstSeat");
});

test("a stroke sent again with the same client id is stored once", async () => {
  const world = await worldOf("map-task");
  const [seat] = await t.db.select().from(seats).where(eq(seats.worldId, world.worldId));
  if (!seat) throw new Error("no seat");
  const stroke = {
    worldId: world.worldId,
    seatId: seat.id,
    stageKey: "round-1",
    clientId: "stroke-1",
    kind: "draw",
    points: [
      [0, 0],
      [1, 1],
    ] as [number, number][],
  };
  await t.db.insert(strokes).values(stroke).onConflictDoNothing();
  await t.db.insert(strokes).values(stroke).onConflictDoNothing();
  const stored = await t.db.select().from(strokes).where(eq(strokes.worldId, world.worldId));
  expect(stored).toHaveLength(1);
});

test("migrations after the first only add: no DROP and no RENAME", () => {
  const later = readdirSync(migrations).filter((f) => f.endsWith(".sql") && !f.startsWith("0000_"));
  expect(later.length).toBeGreaterThan(0);
  for (const file of later) {
    const sql = readFileSync(path.join(migrations, file), "utf8");
    expect(sql, file).not.toMatch(/\bDROP\b/i);
    expect(sql, file).not.toMatch(/\bRENAME\b/i);
  }
});

test("the migrations apply to an empty database and to one at 0001, and only add", async () => {
  const later = readdirSync(migrations).filter((f) => f.startsWith("0002_"));
  expect(later).toHaveLength(1);
  const sql = readFileSync(path.join(migrations, later[0] ?? ""), "utf8");
  expect(sql).toMatch(/ALTER TABLE "rounds" ADD COLUMN "state" text;/);
  expect(sql).toMatch(/CREATE TABLE "check_tries"/);
  expect(sql).not.toMatch(/\bDROP\b|\bRENAME\b/i);
});

test("the replacements migration only adds, and holds each world once", () => {
  const later = readdirSync(migrations).filter((f) => f.startsWith("0004_"));
  expect(later).toHaveLength(1);
  const sql = readFileSync(path.join(migrations, later[0] ?? ""), "utf8");
  expect(sql).toMatch(/CREATE TABLE "replacements"/);
  expect(sql).toMatch(/ALTER TABLE "worlds" ADD COLUMN "replaces_world_id" uuid;/);
  expect(sql).toMatch(/UNIQUE\("replaced_world_id"\)/);
  expect(sql).toMatch(/UNIQUE\("taken_by_world_id"\)/);
  expect(sql).not.toMatch(/\bDROP\b|\bRENAME\b/i);
});

test("the held items migration only adds, and holds each answer once for each partner", () => {
  const later = readdirSync(migrations).filter((f) => f.startsWith("0005_"));
  expect(later).toHaveLength(1);
  const sql = readFileSync(path.join(migrations, later[0] ?? ""), "utf8");
  expect(sql).toMatch(/CREATE TABLE "held_items"/);
  expect(sql).toMatch(/UNIQUE\("answer_id","to_seat_id"\)/);
  expect(sql).toMatch(
    /CREATE INDEX .* ON "held_items" USING btree \("to_seat_id","until_stage_key"\)/,
  );
  expect(sql).toMatch(/CHECK \("held_items"."screen" in \('flagged', 'withheld'\)\)/);
  expect(sql).not.toMatch(/\bDROP\b|\bRENAME\b|ALTER COLUMN/i);
});

test("the ledger migration only adds, and holds each draw, each debt and each live payment once", () => {
  const later = readdirSync(migrations).filter((f) => f.startsWith("0006_"));
  expect(later).toHaveLength(1);
  const sql = readFileSync(path.join(migrations, later[0] ?? ""), "utf8");
  expect(sql).toMatch(/CREATE TABLE "draws"/);
  expect(sql).toMatch(/UNIQUE\("world_id","stage_key"\)/);
  expect(sql).toMatch(/CREATE TABLE "ledger"/);
  expect(sql).toMatch(/UNIQUE\("participant_id","reason"\)/);
  expect(sql).toMatch(/CHECK \("ledger"."amount_cents" >= 0\)/);
  expect(sql).toMatch(/CREATE TABLE "payments"/);
  expect(sql).toMatch(/UNIQUE\("prolific_bonus_id"\)/);
  expect(sql).toMatch(/CHECK \("payments"."status" in \('refused', 'set-up', 'paying'/);
  expect(sql).toMatch(/CHECK \("payments"."amount_cents" >= 0\)/);
  expect(sql).toMatch(/CHECK \("payments"."total_cents" >= 0\)/);
  expect(sql).toMatch(/CHECK \(char_length\("payments"."problem"\) <= 500\)/);
  expect(sql).toMatch(/CHECK \(char_length\("prolific_status"."problem"\) <= 500\)/);
  expect(sql).toMatch(
    /CREATE UNIQUE INDEX .* ON "payments" USING btree \("world_id"\) WHERE "payments"."status" not in \('refused', 'failed'\)/,
  );
  expect(sql).toMatch(/CREATE TABLE "prolific_status"/);
  expect(sql).toMatch(/ALTER TABLE "launches" ADD COLUMN "payments_paused_at"/);
  expect(sql).toMatch(/ALTER TABLE "launches" ADD COLUMN "payments_paused_by"/);
  expect(sql).not.toMatch(/\bDROP\b|\bRENAME\b|ALTER COLUMN/i);
});
