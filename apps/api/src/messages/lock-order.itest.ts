import { createWorld, deliveries, importStudy, seats } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { enterFlow, inWorld } from "../flow/advance.ts";
import { acceptMessage } from "./accept.ts";
import { releaseDue } from "./release.ts";

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

/** Waits until some other connection to this database is waiting for a lock. */
async function untilSomeoneWaits(): Promise<void> {
  const stopAt = Date.now() + 5000;
  while (Date.now() < stopAt) {
    const [row] = await t.db.execute<{ n: number }>(sql`
      select count(*)::int as n from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'`);
    if ((row?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Nobody started waiting for a lock.");
}

test("releasing a message while a seat's place changes deadlocks neither", async () => {
  const study = parseStudy({
    name: `study-${crypto.randomUUID()}`,
    title: "Test",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    delay: { kind: "none" },
  });
  if (!study.ok) throw new Error(study.problems.join(" "));
  const { versionId } = await importStudy(t.db, study.study, await testTeam(t.db));
  const made = await createWorld(t.db, versionId);
  const [a, b] = made.seats.map((seat) => seat.seatId);
  if (!a || !b) throw new Error("The world has no seats.");
  for (const id of [a, b]) await enterFlow(t.db, id);
  await acceptMessage(t.db, { seatId: a, channelKey: "main", clientId: "1", text: "hi" });

  // A change to seat b's place holds the world's lock. While it does, a release starts and gets
  // as far as it can. Only then does the change update seat b, as moving it on would.
  // Each outcome is kept as a value, so whichever fails is reported here, not as stray noise.
  let releasing: Promise<unknown> | undefined;
  const changed = inWorld(t.db, b, async (tx) => {
    releasing = releaseDue(t.db).then(
      (released) => released.length,
      (error: unknown) => error,
    );
    await untilSomeoneWaits();
    await tx
      .update(seats)
      .set({ flowVersion: sql`${seats.flowVersion} + 1` })
      .where(eq(seats.id, b));
  });

  const outcome = await changed.then(
    () => "changed",
    (error: unknown) => error,
  );
  expect(outcome).toBe("changed");
  expect(await releasing).toBe(2);
  const left = await t.db.$count(deliveries, sql`${deliveries.releasedAt} is null`);
  expect(left).toBe(0);
});
