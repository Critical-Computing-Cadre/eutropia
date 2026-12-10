import { setTimeout as sleep } from "node:timers/promises";
import {
  activityRuns,
  createWorld,
  deliveries,
  events,
  importStudy,
  seats,
  studyVersions,
  worlds,
} from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { acceptMessage, Closed } from "../messages/accept.ts";
import { releaseDue } from "../messages/release.ts";
import { endDue } from "./activity.ts";
import { continueFrom, enterFlow } from "./advance.ts";
import { flowView } from "./view.ts";

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

interface Options {
  seconds?: number | null;
  start?: "together" | "first";
  delay?: unknown;
  seats?: unknown[];
}

/** A world whose flow is a page, a chat, and the end. Both seats have arrived at the page. */
async function world(options: Options = {}) {
  const study = parseStudy({
    name: `study-${crypto.randomUUID()}`,
    title: "Test",
    seats: options.seats ?? [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    delay: options.delay ?? { kind: "none" },
    flow: [
      { key: "welcome", step: "page", blocks: [] },
      {
        key: "chat",
        step: "activity",
        channel: "main",
        seconds: options.seconds === undefined ? 60 : options.seconds,
        start: options.start ?? "together",
      },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  if (!study.ok) throw new Error(study.problems.join(" "));
  const { versionId } = await importStudy(t.db, study.study, await testTeam(t.db));
  const made = await createWorld(t.db, versionId);
  const ids = new Map(made.seats.map((seat) => [seat.key, seat.seatId]));
  const seat = (role: string): string => {
    const id = ids.get(role);
    if (!id) throw new Error(`This world has no seat ${role}.`);
    return id;
  };
  for (const id of ids.values()) await enterFlow(t.db, id);
  return { worldId: made.worldId, seat };
}

const view = async (seatId: string) => (await flowView(t.db, seatId)).view;
const runsOf = (worldId: string) =>
  t.db.select().from(activityRuns).where(eq(activityRuns.worldId, worldId));
const logged = (worldId: string, type: string) =>
  t.db.$count(events, and(eq(events.worldId, worldId), eq(events.type, type)));

function send(seatId: string, text = "hello") {
  return acceptMessage(t.db, {
    seatId,
    channelKey: "main",
    clientId: crypto.randomUUID(),
    text,
  });
}

test("the first to arrive waits, and the second starts the chat for both", async () => {
  const w = await world();
  await continueFrom(t.db, w.seat("a"), "welcome");
  expect(await view(w.seat("a"))).toMatchObject({ key: "chat", kind: "waiting", step: 2, of: 3 });
  expect(await runsOf(w.worldId)).toHaveLength(0);
  const waiting = (await flowView(t.db, w.seat("a"))).version;

  await continueFrom(t.db, w.seat("b"), "welcome");
  const [run] = await runsOf(w.worldId);
  if (!run?.endsAt) throw new Error("expected a run with an end");
  expect(run.endsAt.getTime() - run.startedAt.getTime()).toBe(60_000);
  for (const role of ["a", "b"]) {
    expect(await view(w.seat(role))).toEqual({
      key: "chat",
      kind: "activity",
      step: 2,
      of: 3,
      channel: "main",
      endsAt: run.endsAt.toISOString(),
      features: expect.objectContaining({ timer: true }),
      // A chat that isn't a round has none of a round's parts, and no scripted group.
      round: null,
      role: null,
      task: null,
      group: null,
      // Nothing to forward to, and a card would open nothing: this isn't the Messenger look.
      chats: [],
      links: "notice",
      quick: [],
    });
  }
  // The one who was waiting is told again.
  expect((await flowView(t.db, w.seat("a"))).version).toBeGreaterThan(waiting);
  expect(await logged(w.worldId, "activity.started")).toBe(1);
});

test("two arriving at the same instant start one run, every time", async () => {
  for (let round = 0; round < 25; round++) {
    const w = await world();
    await Promise.all([
      continueFrom(t.db, w.seat("a"), "welcome"),
      continueFrom(t.db, w.seat("b"), "welcome"),
    ]);
    expect(await runsOf(w.worldId)).toHaveLength(1);
    const [a, b] = [await view(w.seat("a")), await view(w.seat("b"))];
    if (a.kind !== "activity" || b.kind !== "activity") throw new Error("expected the chat");
    expect(a.endsAt).not.toBeNull();
    expect(a.endsAt).toBe(b.endsAt);
  }
});

test("when the first arrival starts it, the clock doesn't wait for the second", async () => {
  const w = await world({ start: "first" });
  await continueFrom(t.db, w.seat("a"), "welcome");
  const first = await view(w.seat("a"));
  if (first.kind !== "activity") throw new Error("expected the chat");
  await continueFrom(t.db, w.seat("b"), "welcome");
  expect(await view(w.seat("b"))).toEqual(first);
  expect(await runsOf(w.worldId)).toHaveLength(1);
});

test("the chat ends on time, once, and moves everyone on", async () => {
  const w = await world({ seconds: 1 });
  await continueFrom(t.db, w.seat("a"), "welcome");
  await continueFrom(t.db, w.seat("b"), "welcome");
  expect(await endDue(t.db)).toBe(0);
  await sleep(1050);

  // Four copies of the server notice at once.
  const ended = await Promise.all([endDue(t.db), endDue(t.db), endDue(t.db), endDue(t.db)]);
  expect(ended.reduce((sum, count) => sum + count, 0)).toBe(1);
  expect(await logged(w.worldId, "activity.ended")).toBe(1);
  const [run] = await runsOf(w.worldId);
  expect(run?.endReason).toBe("timer");
  for (const role of ["a", "b"]) expect((await view(w.seat(role))).key).toBe("done");
});

test("someone who arrives after the end goes straight past", async () => {
  const w = await world({ seconds: 1, start: "first" });
  await continueFrom(t.db, w.seat("a"), "welcome");
  await sleep(1050);
  await endDue(t.db);
  await continueFrom(t.db, w.seat("b"), "welcome");
  expect((await view(w.seat("b"))).key).toBe("done");
});

test("a seat with the timer off isn't told the end, and still moves on at the end", async () => {
  const w = await world({
    seconds: 1,
    seats: [{ key: "a" }, { key: "b", features: { timer: false } }],
  });
  await continueFrom(t.db, w.seat("a"), "welcome");
  await continueFrom(t.db, w.seat("b"), "welcome");
  expect(await view(w.seat("a"))).toMatchObject({ kind: "activity", endsAt: expect.any(String) });
  expect(await view(w.seat("b"))).toMatchObject({ kind: "activity", endsAt: null });
  await sleep(1050);
  await endDue(t.db);
  expect((await view(w.seat("b"))).key).toBe("done");
});

test("a message is taken only while the chat is open to its sender", async () => {
  const w = await world({ seconds: 1 });
  // On a page.
  await expect(send(w.seat("a"))).rejects.toBeInstanceOf(Closed);
  // Waiting for the other.
  await continueFrom(t.db, w.seat("a"), "welcome");
  await expect(send(w.seat("a"))).rejects.toBeInstanceOf(Closed);

  await continueFrom(t.db, w.seat("b"), "welcome");
  await send(w.seat("a"));
  await expect(
    acceptMessage(t.db, { seatId: w.seat("a"), channelKey: "side", clientId: "x", text: "hi" }),
  ).rejects.toThrow();

  // Time is up, though no copy has yet got round to ending it.
  await sleep(1050);
  await expect(send(w.seat("a"))).rejects.toBeInstanceOf(Closed);
  await endDue(t.db);
  await expect(send(w.seat("b"))).rejects.toBeInstanceOf(Closed);
});

test("a message still held when the chat ends is released and logged all the same", async () => {
  const w = await world({ seconds: 1, delay: { kind: "fixed", ms: 1500 } });
  await continueFrom(t.db, w.seat("a"), "welcome");
  await continueFrom(t.db, w.seat("b"), "welcome");
  const { messageId } = await send(w.seat("a"));
  await sleep(1050);
  await endDue(t.db);
  expect((await view(w.seat("b"))).key).toBe("done");

  await sleep(600);
  await releaseDue(t.db);
  const made = await t.db.select().from(deliveries).where(eq(deliveries.messageId, messageId));
  expect(made).toHaveLength(2);
  for (const delivery of made) expect(delivery.releasedAt).not.toBeNull();
});

test("a chat with no time limit takes messages at once and never ends", async () => {
  const study = parseStudy({
    name: `study-${crypto.randomUUID()}`,
    title: "Open",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
  });
  if (!study.ok) throw new Error(study.problems.join(" "));
  const { versionId } = await importStudy(t.db, study.study, await testTeam(t.db));
  const made = await createWorld(t.db, versionId);
  const a = made.seats[0]?.seatId ?? "";
  await enterFlow(t.db, a);
  expect(await view(a)).toMatchObject({ kind: "activity", endsAt: null, step: 1, of: 1 });
  await send(a);
  await endDue(t.db);
  const [run] = await runsOf(made.worldId);
  expect(run).toMatchObject({ endsAt: null, endedAt: null });
});

test("a run that can't be ended doesn't hold up the others", async () => {
  // A world whose stored study no longer reads, with a run that's overdue.
  const broken = await world({ seconds: 1 });
  const [row] = await t.db.select().from(worlds).where(eq(worlds.id, broken.worldId));
  const study = parseStudy({
    name: `study-${crypto.randomUUID()}`,
    title: "Soon broken",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
  });
  if (!study.ok || !row) throw new Error("setup failed");
  const fresh = await createWorld(
    t.db,
    (await importStudy(t.db, study.study, await testTeam(t.db))).versionId,
  );
  const [freshWorld] = await t.db.select().from(worlds).where(eq(worlds.id, fresh.worldId));
  await t.db
    .update(studyVersions)
    .set({ definition: { nonsense: true } })
    .where(eq(studyVersions.id, freshWorld?.studyVersionId ?? ""));
  await t.db.update(seats).set({ stageKey: "chat" }).where(eq(seats.worldId, fresh.worldId));
  const [stuck] = await t.db
    .insert(activityRuns)
    .values({
      worldId: fresh.worldId,
      stageKey: "chat",
      startedAt: new Date(Date.now() - 60_000),
      endsAt: new Date(Date.now() - 30_000),
    })
    .returning({ id: activityRuns.id });

  const good = await world({ seconds: 1 });
  await continueFrom(t.db, good.seat("a"), "welcome");
  await continueFrom(t.db, good.seat("b"), "welcome");
  await sleep(1050);

  const complaints = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await endDue(t.db)).toBe(1);
    expect((await view(good.seat("a"))).key).toBe("done");
    expect(complaints).toHaveBeenCalled();
    // The complaint names the kind of error, and nothing from the study or its people.
    expect(String(complaints.mock.calls[0]?.[0])).toMatch(/^Ending an activity failed: /);
  } finally {
    complaints.mockRestore();
    // So it isn't tried again by every later test.
    await t.db.delete(activityRuns).where(eq(activityRuns.id, stuck?.id ?? ""));
  }
});
