import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import type { DelayRule } from "@moshi/core";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { connect, type TestClient } from "./client.ts";
import { NOTIFY_CHANNEL } from "./protocol.ts";
import { startServer } from "./server.ts";
import { releaseDue } from "./store.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Set DATABASE_URL. See .env.example.");

/** The blame study's rule, a tenth the size, so the tests are quick. */
const rule: DelayRule = { kind: "by-length", baseMs: 300, perCharMs: 10, capMs: 600 };

interface Copy {
  url: string;
  close(): Promise<void>;
}

async function startCopy(): Promise<Copy> {
  const server = await startServer({
    port: 0,
    databaseUrl: databaseUrl as string,
    rule,
    sweepMs: 200,
  });
  return { url: `ws://127.0.0.1:${server.port}`, close: server.close };
}

let one: Copy;
let two: Copy;
let world: string;
let a: TestClient;
let b: TestClient;

beforeAll(async () => {
  const sql = postgres(databaseUrl);
  await sql.unsafe(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
  await sql.end();
  one = await startCopy();
  two = await startCopy();
});

afterAll(async () => {
  await one.close();
  await two.close();
});

// Each test has its own world, with a on the first copy and b on the second.
beforeEach(async () => {
  world = randomUUID();
  a = await connect(one.url, world, "a");
  b = await connect(two.url, world, "b");
});

afterEach(() => {
  a.close();
  b.close();
});

test("a message crosses from one copy to the other, held by the rule", async () => {
  const sent = Date.now();
  await a.send("hello"); // 300 + 5 * 10 = 350 ms
  const [d] = await b.waitFor(1, 2000);
  const held = Date.now() - sent;
  expect(d?.text).toBe("hello");
  expect(d?.fromSeat).toBe("a");
  expect(held).toBeGreaterThanOrEqual(350);
  expect(held).toBeLessThan(350 + 300);
  // The sender gets no delivery of their own message.
  expect(a.received).toHaveLength(0);
});

test("a short message doesn't overtake a long one", async () => {
  // The long one is held 300 + 30 * 10 = 600 ms. The short one, sent 50 ms later, would be held
  // 320 ms by the rule, and so arrive first.
  await a.send("x".repeat(30));
  await sleep(50);
  await a.send("ok");
  const got = await b.waitFor(2, 2000);
  expect(got.map((d) => d.text)).toEqual(["x".repeat(30), "ok"]);
  expect(Date.parse(got[1]!.deliverAt)).toBeGreaterThanOrEqual(Date.parse(got[0]!.deliverAt));
});

test("a resend is recorded once", async () => {
  const first = await a.send("once", "client-id-1");
  const again = await a.send("once", "client-id-1");
  expect(again.messageId).toBe(first.messageId);
  await sleep(1000);
  expect(b.received.filter((d) => d.text === "once")).toHaveLength(1);
});

test("two copies deliver once", async () => {
  // Twenty messages in a burst, with both copies looking for due messages every 200 ms.
  await Promise.all(Array.from({ length: 20 }, (_, i) => a.send(`m${i}`)));
  const got = await b.waitFor(20, 5000);
  await sleep(600);
  expect(b.received).toHaveLength(20);
  expect(new Set(got.map((d) => d.messageId)).size).toBe(20);
});

test("a held message survives the copy that accepted it stopping", async () => {
  const three = await startCopy();
  const a3 = await connect(three.url, world, "a");
  await a3.send("x".repeat(30)); // due in 600 ms
  await three.close();
  // Another copy's regular look finds it.
  const [d] = await b.waitFor(1, 3000);
  expect(d?.text).toBe("x".repeat(30));
});

test("reconnect gets what came due", async () => {
  const before = new Date().toISOString();
  b.close();
  await a.send("while away");
  await sleep(800); // it comes due with b gone
  const back = await connect(two.url, world, "b", before);
  const [d] = await back.waitFor(1, 2000);
  expect(d?.text).toBe("while away");
  await sleep(400);
  expect(back.received).toHaveLength(1);
  back.close();
});

test("a burst from one person arrives in the order it was sent", async () => {
  const texts = Array.from({ length: 30 }, (_, i) => `m${i}`);
  // Not awaited one by one: they go down the socket back to back, as after a reconnect.
  await Promise.all(texts.map((text) => a.send(text)));
  const got = await b.waitFor(30, 5000);
  expect(got.map((d) => d.text)).toEqual(texts);
});

test("reconnect gets a message due at the same moment as the last one seen", async () => {
  // The short one waits for the long one, so both are due at the same moment.
  await a.send("x".repeat(30));
  await a.send("ok");
  const [first] = await b.waitFor(1, 2000);
  b.close();
  await sleep(300);
  // b saw only the first before the connection dropped, and asks for what came after it.
  const back = await connect(two.url, world, "b", first!.deliverAt);
  const got = await back.waitFor(2, 2000);
  expect(got.map((d) => d.text)).toContain("ok");
  back.close();
});

test("the server says what time it is when a client may start", async () => {
  const before = Date.now();
  const c = await connect(one.url, world, "c");
  expect(Date.parse(c.serverTime)).toBeGreaterThanOrEqual(before - 1000);
  expect(Date.parse(c.serverTime)).toBeLessThanOrEqual(Date.now() + 1000);
  c.close();
});

test("two copies releasing at the same moment release each delivery once", async () => {
  const sql1 = postgres(databaseUrl, { onnotice: () => {} });
  const sql2 = postgres(databaseUrl, { onnotice: () => {} });
  let announced = 0;
  const listener = await sql1.listen(NOTIFY_CHANNEL, (payload) => {
    if (JSON.parse(payload).world === lonely) announced++;
  });
  // A world nobody is connected to, with 200 deliveries already due.
  const lonely = randomUUID();
  await sql1`insert into spike_seats (world_id, seat) values (${lonely}, 'a'), (${lonely}, 'b')`;
  for (let i = 0; i < 200; i++) {
    const [message] = await sql1<{ id: string }[]>`
      insert into spike_messages (world_id, from_seat, client_id, text)
      values (${lonely}, 'a', ${String(i)}, 'x') returning id`;
    await sql1`
      insert into spike_deliveries (message_id, world_id, to_seat, deliver_at)
      values (${message!.id}, ${lonely}, 'b', now() - interval '1 second')`;
  }
  // The two running copies are also looking, so six releases race for the same rows.
  await Promise.all([releaseDue(sql1), releaseDue(sql2), releaseDue(sql1), releaseDue(sql2)]);
  await sleep(500);
  expect(announced).toBe(200);
  await listener.unlisten();
  await sql1.end();
  await sql2.end();
});

test("a long message arrives whole", async () => {
  const long = "é".repeat(10_000); // 20,000 bytes, more than a Postgres notification can carry
  await a.send(long);
  const [d] = await b.waitFor(1, 3000);
  expect(d?.text).toBe(long);
});
