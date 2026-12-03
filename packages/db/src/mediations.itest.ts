import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { loadStudy } from "@eutropia/study-files";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { settleMediation } from "./mediations.ts";
import { channels, mediations, messages } from "./schema.ts";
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

async function pendingMediation() {
  const loaded = await loadStudy(path.join(examples, "map-task"));
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const { versionId } = await importStudy(t.db, loaded.study, await testTeam(t.db));
  const world = await createWorld(t.db, versionId);
  const [channel] = await t.db
    .insert(channels)
    .values({ worldId: world.worldId, key: "chat" })
    .returning();
  const [message] = await t.db
    .insert(messages)
    .values({
      channelId: channel?.id ?? "",
      fromSeatId: world.seats[0]?.seatId ?? "",
      clientId: crypto.randomUUID(),
      text: "helo",
    })
    .returning();
  const [row] = await t.db
    .insert(mediations)
    .values({
      messageId: message?.id ?? "",
      mediator: "spell",
      kind: "spell-check",
      status: "pending",
    })
    .returning();
  return row?.id ?? "";
}

test("settling a pending mediation works once, and the first status stays", async () => {
  const id = await pendingMediation();
  const first = await t.db.transaction((tx) =>
    settleMediation(tx, id, { status: "applied", proposed: "hello", checks: [] }),
  );
  const second = await t.db.transaction((tx) => settleMediation(tx, id, { status: "late" }));
  expect(first).toBe(true);
  expect(second).toBe(false);
  const [mine] = await t.db.select().from(mediations).where(eq(mediations.id, id));
  expect(mine?.status).toBe("applied");
  expect(mine?.proposed).toBe("hello");
  expect(mine?.doneAt).not.toBeNull();
});

test("the migration for mediations only adds", () => {
  const dir = path.resolve(import.meta.dirname, "../migrations");
  const file = readdirSync(dir).find((name) => name.startsWith("0003_"));
  const sql = readFileSync(path.join(dir, file ?? ""), "utf8");
  expect(sql).toMatch(/CREATE TABLE "mediations"/);
  expect(sql).toMatch(/ADD COLUMN "message_id"/);
  expect(sql).not.toMatch(/DROP|RENAME|ALTER COLUMN/i);
});
