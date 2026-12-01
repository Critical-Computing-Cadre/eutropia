import { randomUUID } from "node:crypto";
import { connections, importStudy, launchStudy, participants } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { eq, isNotNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "./server.ts";
import { connectWithSession, type EnteredBody, enterByStudy } from "./test-client.ts";

// After every copy of the server has been stopped for longer than the grace period, the first
// to start must not drop everyone who was connected when they stopped.

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

async function startCopy() {
  const server = await startServer({ port: 0, databaseUrl: t.url, sweepMs: 100, refreshMs: 300 });
  return { url: `http://127.0.0.1:${server.port}`, close: server.close };
}

test("a server started after a long stop gives everyone away a fresh grace period", async () => {
  const checked = parseStudy({
    name: `grace-${randomUUID()}`,
    title: "A study",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    dropout: { graceSeconds: 60 },
    flow: [
      { key: "lobby", step: "lobby" },
      { key: "chat", step: "activity", channel: "main", seconds: 600, start: "together" },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");

  const first = await startCopy();
  const sessions: string[] = [];
  for (let i = 0; i < 2; i++) {
    const entered = await enterByStudy(first.url, launch.code);
    const session = (entered.body as EnteredBody).session;
    sessions.push(session);
    await connectWithSession(first.url, session);
  }
  await vi.waitFor(async () =>
    expect(await t.db.$count(participants, isNotNull(participants.seatId))).toBe(2),
  );
  // Every copy stops: everyone is marked away. Then ten minutes pass.
  await first.close();
  await t.db.delete(connections);
  await t.db
    .update(participants)
    .set({ awaySince: sql`clock_timestamp() - interval '10 minutes'` })
    .where(eq(participants.launchId, launch.launchId));

  const second = await startCopy();
  try {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const people = await t.db
      .select()
      .from(participants)
      .where(eq(participants.launchId, launch.launchId));
    expect(people.map((person) => person.ending)).toEqual([null, null]);
    for (const person of people) {
      expect(Date.now() - (person.awaySince?.getTime() ?? 0)).toBeLessThan(10_000);
    }
    // And someone who comes back carries on.
    const back = await connectWithSession(second.url, sessions[0] ?? "");
    expect(back.flow.view.kind).toBe("activity");
    back.close();
  } finally {
    await second.close();
  }
});
