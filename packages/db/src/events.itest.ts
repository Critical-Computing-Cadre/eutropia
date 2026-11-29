import { afterAll, beforeAll, expect, test } from "vitest";
import { recordEvent } from "./events.ts";
import { events } from "./schema.ts";
import { type TestDb, withTestDb } from "./testing.ts";

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

const payload = { studyId: crypto.randomUUID(), versionId: crypto.randomUUID(), number: 1 };

test("a valid event is stored", async () => {
  const stored = await recordEvent(t.db, { type: "study.imported", payload });
  expect(stored?.id).toBeGreaterThan(0);
});

test("a payload that fails its schema throws and stores nothing", async () => {
  const before = await t.db.$count(events);
  const bad = { ...payload, number: "one" } as unknown as typeof payload;
  await expect(recordEvent(t.db, { type: "study.imported", payload: bad })).rejects.toThrow();
  expect(await t.db.$count(events)).toBe(before);
});

test("a repeat with the same client id is ignored", async () => {
  const clientId = crypto.randomUUID();
  const first = await recordEvent(t.db, { type: "study.imported", payload, clientId });
  const before = await t.db.$count(events);
  const second = await recordEvent(t.db, { type: "study.imported", payload, clientId });
  expect(first).not.toBeNull();
  expect(second).toBeNull();
  expect(await t.db.$count(events)).toBe(before);
});
