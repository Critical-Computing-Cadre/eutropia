import { createWorld, deliveries, events, importStudy, messages, seats } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { enterFlow } from "../flow/advance.ts";
import { acceptMessage } from "./accept.ts";
import { readSince } from "./read.ts";
import { nextDue, releaseDue } from "./release.ts";

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

const BLAME = { kind: "by-length", baseMs: 3000, perCharMs: 30, capMs: 6000 } as const;

/** A fresh world, so tests don't see each other's messages. Returns seat ids by key. */
async function world(delay: unknown = BLAME, roles = ["a", "b"]) {
  const study = parseStudy({
    name: `study-${crypto.randomUUID()}`,
    title: "Test",
    seats: roles.map((role) => ({ key: role })),
    channels: [{ key: "main" }],
    delay,
  });
  if (!study.ok) throw new Error(study.problems.join(" "));
  const { versionId } = await importStudy(t.db, study.study, await testTeam(t.db));
  const made = await createWorld(t.db, versionId);
  const ids = new Map(made.seats.map((s) => [s.key, s.seatId]));
  // As if each seat had been opened: a chat takes messages only from seats that have arrived.
  for (const id of ids.values()) await enterFlow(t.db, id);
  const seat = (role: string): string => {
    const id = ids.get(role);
    if (!id) throw new Error(`This world has no seat ${role}.`);
    return id;
  };
  return { worldId: made.worldId, seat, seatIds: [...ids.values()] };
}

function send(seatId: string, text: string, clientId: string = crypto.randomUUID()) {
  return acceptMessage(t.db, { seatId, channelKey: "main", clientId, text });
}

async function deliveriesOf(messageId: string) {
  return t.db.select().from(deliveries).where(eq(deliveries.messageId, messageId));
}

/** Makes every delivery in a world due now, so a test doesn't have to wait out the delay. */
async function makeDue(worldId: string) {
  // One time for every row. The clock's own time would differ from row to row, in whatever
  // order the database happened to visit them, and that order would then pass for the order sent.
  await t.db.execute(sql`
    update deliveries set deliver_at = now() - interval '1 second'
    where released_at is null
      and to_seat_id in (select id from seats where world_id = ${worldId})`);
}

test("a message makes a delivery for the sender at once and for the partner by the rule", async () => {
  const w = await world();
  const text = "hello there"; // 11 characters
  const { messageId, sentAt, repeat } = await send(w.seat("a"), text);
  expect(repeat).toBe(false);

  const made = await deliveriesOf(messageId);
  expect(made).toHaveLength(2);
  const own = made.find((d) => d.toSeatId === w.seat("a"));
  const partner = made.find((d) => d.toSeatId === w.seat("b"));
  expect(own?.deliverAt.getTime()).toBe(sentAt.getTime());
  expect(own?.steps).toEqual([]);
  expect(partner?.deliverAt.getTime()).toBe(sentAt.getTime() + 3000 + 30 * 11);
  expect(partner?.text).toBe(text);
  expect(partner?.steps).toEqual([{ kind: "delay", rule: BLAME, ms: 3330 }]);
});

test("the delay is capped", async () => {
  const w = await world();
  const { messageId, sentAt } = await send(w.seat("a"), "x".repeat(500));
  const partner = (await deliveriesOf(messageId)).find((d) => d.toSeatId === w.seat("b"));
  expect(partner?.deliverAt.getTime()).toBe(sentAt.getTime() + 6000);
});

test("a resend with the same client id adds nothing", async () => {
  const w = await world();
  const clientId = crypto.randomUUID();
  const first = await send(w.seat("a"), "once", clientId);
  const second = await send(w.seat("a"), "once", clientId);
  expect(second).toEqual({ ...first, repeat: true, dueAt: [] });
  expect(await t.db.$count(messages, eq(messages.fromSeatId, w.seat("a")))).toBe(1);
  expect(await deliveriesOf(first.messageId)).toHaveLength(2);
});

test("a short message doesn't overtake a long one", async () => {
  const w = await world();
  const long = await send(w.seat("a"), "x".repeat(100));
  const short = await send(w.seat("a"), "ok");
  const longAt = (await deliveriesOf(long.messageId)).find((d) => d.toSeatId === w.seat("b"));
  const shortAt = (await deliveriesOf(short.messageId)).find((d) => d.toSeatId === w.seat("b"));

  expect(shortAt?.deliverAt.getTime()).toBe(longAt?.deliverAt.getTime());
  expect(shortAt?.ruleAt.getTime()).toBeLessThan(shortAt?.deliverAt.getTime() ?? 0);
  expect(shortAt?.steps).toHaveLength(2);
  expect(shortAt?.steps).toContainEqual({
    kind: "keep-order",
    waitedMs: (shortAt?.deliverAt.getTime() ?? 0) - (shortAt?.ruleAt.getTime() ?? 0),
  });
});

test("a study can turn keeping order off", async () => {
  const study = parseStudy({
    name: `study-${crypto.randomUUID()}`,
    title: "Test",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    delay: BLAME,
    keepOrder: false,
  });
  if (!study.ok) throw new Error("bad study");
  const { versionId } = await importStudy(t.db, study.study, await testTeam(t.db));
  const made = await createWorld(t.db, versionId);
  const a = made.seats.find((s) => s.key === "a")?.seatId ?? "";
  const b = made.seats.find((s) => s.key === "b")?.seatId ?? "";
  await enterFlow(t.db, a);

  const long = await send(a, "x".repeat(100));
  const short = await send(a, "ok");
  const longAt = (await deliveriesOf(long.messageId)).find((d) => d.toSeatId === b);
  const shortAt = (await deliveriesOf(short.messageId)).find((d) => d.toSeatId === b);
  expect(shortAt?.deliverAt.getTime()).toBeLessThan(longAt?.deliverAt.getTime() ?? 0);
});

test("thirty messages fired at once from one seat are all recorded, one after another", async () => {
  const w = await world();
  const sent = await Promise.all(Array.from({ length: 30 }, (_, i) => send(w.seat("a"), `m${i}`)));
  expect(new Set(sent.map((s) => s.messageId)).size).toBe(30);

  // One at a time means each saw the one before it: no two arrive at the partner out of the
  // order they were recorded in.
  const rows = await t.db
    .select({ sentAt: messages.sentAt, deliverAt: deliveries.deliverAt })
    .from(deliveries)
    .innerJoin(messages, eq(messages.id, deliveries.messageId))
    .where(eq(deliveries.toSeatId, w.seat("b")))
    .orderBy(asc(messages.sentAt));
  expect(rows).toHaveLength(30);
  for (let i = 1; i < rows.length; i++) {
    expect(rows[i]?.deliverAt.getTime()).toBeGreaterThanOrEqual(
      rows[i - 1]?.deliverAt.getTime() ?? 0,
    );
  }
});

test("a message to a channel that doesn't exist is refused", async () => {
  const w = await world();
  await expect(
    acceptMessage(t.db, { seatId: w.seat("a"), channelKey: "nope", clientId: "1", text: "hi" }),
  ).rejects.toThrow(/channel/);
});

test("releasing numbers each seat's deliveries from 1 with no gaps", async () => {
  const w = await world({ kind: "none" });
  await releaseDue(t.db); // Clears anything other tests left due.
  for (const text of ["one", "two", "three"]) await send(w.seat("a"), text);

  const released = (await releaseDue(t.db)).filter((r) => r.worldId === w.worldId);
  expect(released).toHaveLength(6);
  for (const seatId of [w.seat("a"), w.seat("b")]) {
    const numbers = released.filter((r) => r.seatId === seatId).map((r) => r.seq);
    expect(numbers).toEqual([1, 2, 3]);
  }
  expect((await releaseDue(t.db)).filter((r) => r.worldId === w.worldId)).toEqual([]);

  const items = await readSince(t.db, w.seat("b"), 0);
  expect(items.map((item) => item.delivery.text)).toEqual(["one", "two", "three"]);
});

test("nothing is released before it's due", async () => {
  const w = await world();
  const { messageId } = await send(w.seat("a"), "wait for it");
  const released = (await releaseDue(t.db)).filter((r) => r.worldId === w.worldId);
  expect(released.map((r) => r.seatId)).toEqual([w.seat("a")]);

  const due = await nextDue(t.db);
  const partner = (await deliveriesOf(messageId)).find((d) => d.toSeatId === w.seat("b"));
  expect(due?.getTime()).toBeLessThanOrEqual(partner?.deliverAt.getTime() ?? 0);
});

test("four releases at once over 200 due deliveries number every seat without gap or repeat", async () => {
  const w = await world(BLAME, ["a", "b", "c", "d"]);
  await releaseDue(t.db);
  for (let i = 0; i < 50; i++) {
    await send(w.seat(["a", "b", "c", "d"][i % 4] ?? "a"), `m${i}`);
  }
  // The senders' own copies are due already. Release those, then make the other 150 due together
  // with 50 more, so 200 are waiting.
  await releaseDue(t.db);
  for (let i = 0; i < 17; i++) await send(w.seat("a"), `extra${i}`);
  await makeDue(w.worldId);
  const waiting = await t.db.execute<{ n: number }>(sql`
    select count(*)::int as n from deliveries
    where released_at is null and to_seat_id in (select id from seats where world_id = ${w.worldId})`);
  expect(waiting[0]?.n).toBeGreaterThanOrEqual(200);

  const rounds = await Promise.all([1, 2, 3, 4].map(() => releaseDue(t.db)));
  const released = rounds.flat().filter((r) => r.worldId === w.worldId);
  // Each delivery was released by exactly one of the four.
  expect(new Set(released.map((r) => r.deliveryId)).size).toBe(released.length);
  // A seat another call held is skipped, so one more pass picks up anything left.
  released.push(...(await releaseDue(t.db)).filter((r) => r.worldId === w.worldId));
  expect(released.length).toBe(waiting[0]?.n);

  for (const seatId of w.seatIds) {
    const rows = await t.db
      .select({ seq: deliveries.seq, deliverAt: deliveries.deliverAt })
      .from(deliveries)
      .where(eq(deliveries.toSeatId, seatId))
      .orderBy(asc(deliveries.seq));
    expect(rows.map((r) => r.seq)).toEqual(rows.map((_, i) => i + 1));
    const [seat] = await t.db.select().from(seats).where(eq(seats.id, seatId));
    expect(seat?.lastSeq).toBe(rows.length);
  }
});

test("within a seat, numbers follow arrival time", async () => {
  const w = await world({ kind: "fixed", ms: 50 });
  await send(w.seat("a"), "first");
  await send(w.seat("a"), "second");
  await send(w.seat("a"), "third");
  await makeDue(w.worldId);
  // All three are now due at nearly the same moment; the order sent has to survive.
  await releaseDue(t.db);
  const items = await readSince(t.db, w.seat("b"), 0);
  expect(items.map((item) => item.delivery.text)).toEqual(["first", "second", "third"]);
  expect(items.map((item) => item.seq)).toEqual([1, 2, 3]);
});

test("reading from a number gives only what came after it", async () => {
  const w = await world({ kind: "none" });
  for (let i = 1; i <= 5; i++) await send(w.seat("a"), `m${i}`);
  await releaseDue(t.db);
  const items = await readSince(t.db, w.seat("b"), 3);
  expect(items.map((item) => item.seq)).toEqual([4, 5]);
  expect(items[0]?.delivery).toMatchObject({ fromSeat: "a", channelKey: "main", clientId: null });
  expect((await readSince(t.db, w.seat("b"), 0, 2)).map((item) => item.seq)).toEqual([1, 2]);
});

test("only the sender's own copy carries the client id", async () => {
  const w = await world({ kind: "none" });
  const clientId = crypto.randomUUID();
  await send(w.seat("a"), "mine", clientId);
  await releaseDue(t.db);
  expect((await readSince(t.db, w.seat("a"), 0))[0]?.delivery.clientId).toBe(clientId);
  expect((await readSince(t.db, w.seat("b"), 0))[0]?.delivery.clientId).toBeNull();
});

test("a long message with emoji and right-to-left text comes back unchanged", async () => {
  const w = await world({ kind: "none" });
  const start = "👨‍👩‍👧 🇨🇦 مرحبا بالعالم ";
  const text = start + "é".repeat(20_000 - start.length);
  expect(text).toHaveLength(20_000);
  await send(w.seat("a"), text);
  await releaseDue(t.db);
  expect((await readSince(t.db, w.seat("b"), 0))[0]?.delivery.text).toBe(text);
});

test("the log records each step, and never the words", async () => {
  const w = await world({ kind: "none" });
  const secret = `words-${crypto.randomUUID()}`;
  await send(w.seat("a"), secret);
  await releaseDue(t.db);

  const logged = await t.db.select().from(events).where(eq(events.worldId, w.worldId));
  const types = logged.map((event) => event.type);
  expect(types.filter((type) => type === "message.sent")).toHaveLength(1);
  expect(types.filter((type) => type === "delivery.created")).toHaveLength(2);
  expect(types.filter((type) => type === "delivery.released")).toHaveLength(2);

  const all = await t.db
    .select({ payload: events.payload })
    .from(events)
    .where(inArray(events.type, ["message.sent", "delivery.created", "delivery.released"]));
  expect(JSON.stringify(all)).not.toContain(secret);
});

test("two deliveries due at the same instant keep their order under a stream of releases", async () => {
  // Honest note: on a laptop this passes even with the clock read per row, which is the fault it
  // was written for. A reviewer reproduced that fault with 1,500 seats. It stays as a guard.
  // A short message that waited behind a long one is due at exactly the same moment. A release
  // running as that moment passes must never number the second before the first. It takes a big
  // world to catch: the release has to be part-way through its rows when the moment comes.
  const roles = Array.from({ length: 150 }, (_, i) => `s${i}`);
  const w = await world({ kind: "none" }, roles);
  await releaseDue(t.db);
  const rounds = 20;
  for (let i = 0; i < rounds; i++) {
    await send(w.seat("s0"), `filler ${i}`);
    await send(w.seat("s0"), `first ${i}`);
    await send(w.seat("s0"), `second ${i}`);
  }
  await releaseDue(t.db); // The sender's own copies.
  // Each round: a filler, so the seat is already being worked on, then two milliseconds later the
  // pair, due together. now() is the same for every row, so a pair gets exactly the same time.
  await t.db.execute(sql`
    update deliveries d set deliver_at = now() + interval '200 milliseconds'
      + (((regexp_match(m.text, '[0-9]+'))[1])::int * interval '12 milliseconds')
      + (case when m.text like 'filler%' then interval '0' else interval '2 milliseconds' end)
    from messages m
    where m.id = d.message_id and d.released_at is null
      and d.to_seat_id in (select id from seats where world_id = ${w.worldId})`);

  const stopAt = Date.now() + 900;
  await Promise.all(
    [1, 2, 3].map(async () => {
      while (Date.now() < stopAt) await releaseDue(t.db);
    }),
  );
  await releaseDue(t.db);

  const outOfOrder: string[] = [];
  for (const role of roles.slice(1)) {
    const texts = (await readSince(t.db, w.seat(role), 0, 1000)).map((item) => item.delivery.text);
    expect(texts).toHaveLength(rounds * 3);
    for (const [i, text] of texts.entries()) {
      if (text.startsWith("second") && texts[i - 1] !== text.replace("second", "first")) {
        outOfOrder.push(`${role}: ${text}`);
      }
    }
  }
  expect(outOfOrder).toEqual([]);
}, 120_000);
