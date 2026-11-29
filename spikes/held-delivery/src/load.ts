/**
 * Measures how long a message takes to reach the other person, with many pairs talking at once.
 *
 *   pnpm --filter @moshi/spike-held-delivery load -- --pairs 200 --seconds 60
 *
 * It starts two copies of the server, puts the two people of each pair on different copies, and
 * has everyone send a message every two seconds. It prints one line of JSON.
 *
 * With no delay rule, the times are from sending to arriving. With `--hold 1000`, every message is
 * held one second, and the times are how late each one was: arrival, minus sending, minus the hold.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import postgres from "postgres";
import { connect, type TestClient } from "./client.ts";
import { startServer } from "./server.ts";

const { values } = parseArgs({
  options: {
    pairs: { type: "string", default: "200" },
    seconds: { type: "string", default: "60" },
    hold: { type: "string", default: "0" },
  },
});
const pairs = Number(values.pairs);
const seconds = Number(values.seconds);
const hold = Number(values.hold);

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Set DATABASE_URL. See .env.example.");

const sql = postgres(databaseUrl, { onnotice: () => {} });
await sql.unsafe(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
await sql.end();

const rule = hold > 0 ? ({ kind: "fixed", ms: hold } as const) : ({ kind: "none" } as const);
const options = { port: 0, databaseUrl, rule, sweepMs: 200 };
const one = await startServer(options);
const two = await startServer(options);
const url = (port: number) => `ws://127.0.0.1:${port}`;

const latencies: number[] = [];
const seen = new Map<string, number>();
let sent = 0;

const clients: TestClient[] = [];
for (let i = 0; i < pairs; i++) {
  const world = randomUUID();
  const a = await connect(url(one.port), world, "a");
  const b = await connect(url(two.port), world, "b");
  for (const client of [a, b]) {
    client.onDelivery = (delivery) => {
      // The text is the time it was sent, on this machine's clock.
      latencies.push(Date.now() - Number(delivery.text) - hold);
      seen.set(delivery.messageId, (seen.get(delivery.messageId) ?? 0) + 1);
    };
    clients.push(client);
  }
}

const stopAt = Date.now() + seconds * 1000;
await Promise.all(
  clients.map(async (client) => {
    await sleep(Math.random() * 2000);
    while (Date.now() < stopAt) {
      sent++;
      void client.send(String(Date.now()));
      await sleep(2000);
    }
  }),
);
// Time for the last messages to arrive.
await sleep(3000 + hold);

for (const client of clients) client.close();
await one.close();
await two.close();

latencies.sort((x, y) => x - y);
const at = (fraction: number) => latencies[Math.floor((latencies.length - 1) * fraction)] ?? null;
console.log(
  JSON.stringify({
    pairs,
    seconds,
    holdMs: hold,
    sent,
    received: latencies.length,
    p50Ms: at(0.5),
    p95Ms: at(0.95),
    maxMs: at(1),
    lost: sent - seen.size,
    duplicated: [...seen.values()].filter((count) => count > 1).length,
  }),
);
