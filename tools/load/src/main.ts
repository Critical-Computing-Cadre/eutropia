/**
 * Measures how long a message takes to reach the other person, with many pairs talking at once.
 *
 *   pnpm --filter @eutropia/load start -- --pairs 200 --seconds 60
 *
 * By default it makes a database of its own and starts two copies of the server on it, puts the
 * two people of each pair on different copies, and has everyone send a message every two seconds.
 * It prints one line of JSON.
 *
 * With no hold, the times are from sending to arriving at the partner. With `--hold 1000`, every
 * message is held one second, and the times are how late each one was.
 *
 * To measure servers that are already running, give their addresses with `--url a,b`. The pairs
 * are then made in the database DATABASE_URL names, which has to be the one those servers use.
 *
 * With `--study <code> --url <address>`, people arrive by that launch's link instead, as people do,
 * wait in the lobby and are matched, then chat. No database is needed, so this works against
 * staging. Use the `load-test` example study. Add `--prolific` for a study that recruits there.
 *
 * With the `load-rounds` example, the chat is a round of the map task, and whoever can draw (the
 * follower) also sends a line every two seconds. The result then counts the lines sent and kept,
 * and how big a follower's drawing is when it's sent again on connecting.
 *
 * With `--example <name>`, it does all that on this machine: a database of its own, two copies of
 * the server, and the example study from `studies/examples` imported and launched. Any model the
 * study calls is a stand-in that answers after `--model-ms` (800 by default), correcting the typo
 * in each message, so nothing is spent. Times are counted from when each message was due by the
 * study's delay rule. It adds what the database says about the spell-checks:
 *
 *   pnpm --filter @eutropia/load start -- --example load-rounds --pairs 100 --seconds 120
 */

import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { startServer } from "@eutropia/api/server";
import { connect, type TestClient } from "@eutropia/api/test-client";
import { createDb, createWorld, importStudy } from "@eutropia/db";
import { testTeam, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { onThisMachine } from "./example.ts";
import { throughLobby } from "./lobby.ts";

const { values } = parseArgs({
  // pnpm passes a bare "--" through when the command is written `start -- --pairs 200`.
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: {
    pairs: { type: "string", default: "200" },
    seconds: { type: "string", default: "60" },
    hold: { type: "string", default: "0" },
    url: { type: "string" },
    study: { type: "string" },
    prolific: { type: "boolean", default: false },
    example: { type: "string" },
    "model-ms": { type: "string", default: "800" },
  },
});
const pairs = Number(values.pairs);
const seconds = Number(values.seconds);
const hold = Number(values.hold);

if (values.example) {
  const result = await onThisMachine({
    folder: path.resolve(import.meta.dirname, "../../../studies/examples", values.example),
    pairs,
    seconds,
    modelMs: Number(values["model-ms"]),
  });
  console.log(JSON.stringify({ pairs, seconds, example: values.example, ...result }));
  process.exit(result.matched === result.people && result.lost === 0 ? 0 : 1);
}

if (values.study) {
  if (!values.url) throw new Error("With --study, give the server's address with --url.");
  const result = await throughLobby({
    urls: values.url.split(","),
    code: values.study,
    pairs,
    seconds,
    prolific: values.prolific,
  });
  console.log(JSON.stringify({ pairs, seconds, ...result }));
  process.exit(result.matched === result.people && result.lost === 0 ? 0 : 1);
}

const stops: (() => Promise<void>)[] = [];
let urls: string[];
let databaseUrl: string;

if (values.url) {
  urls = values.url.split(",");
  databaseUrl = process.env.DATABASE_URL ?? "";
  if (!databaseUrl) throw new Error("With --url, set DATABASE_URL to the servers' database.");
} else {
  const own = await withTestDb();
  databaseUrl = own.url;
  const copies = [
    // A load run never pays bonuses.
    await startServer({ port: 0, databaseUrl, prolific: null }),
    await startServer({ port: 0, databaseUrl, prolific: null }),
  ];
  urls = copies.map((copy) => `http://127.0.0.1:${copy.port}`);
  stops.push(...copies.map((copy) => copy.close), own.close);
}

const database = createDb(databaseUrl);
const study = parseStudy({
  name: `load-${Date.now()}`,
  title: "Load test",
  seats: [{ key: "a" }, { key: "b" }],
  channels: [{ key: "main" }],
  delay: hold > 0 ? { kind: "fixed", ms: hold } : { kind: "none" },
});
if (!study.ok) throw new Error(study.problems.join(" "));
const { versionId } = await importStudy(database.db, study.study, await testTeam(database.db));

const latencies: number[] = [];
const arrived = new Set<string>();
let repeated = 0;
let sent = 0;

const clients: TestClient[] = [];
for (let i = 0; i < pairs; i++) {
  const world = await createWorld(database.db, versionId);
  for (const [index, seat] of world.seats.entries()) {
    // The two people of a pair go to different copies, when there's more than one.
    const client = await connect(urls[index % urls.length] ?? "", seat.token);
    const numbers = new Set<number>();
    client.onItem = (item) => {
      // A number seen twice on one connection is a repeat, whatever the cause.
      if (numbers.has(item.seq)) repeated++;
      numbers.add(item.seq);
      if (item.delivery.fromSeat === client.seat) return;
      // The text is the time it was sent, on this machine's clock.
      latencies.push(Date.now() - Number(item.delivery.text) - hold);
      arrived.add(item.delivery.messageId);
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
await database.close();
for (const stop of stops) await stop();

latencies.sort((x, y) => x - y);
const at = (fraction: number) => latencies[Math.floor((latencies.length - 1) * fraction)] ?? null;
console.log(
  JSON.stringify({
    pairs,
    seconds,
    holdMs: hold,
    copies: urls.length,
    sent,
    received: latencies.length,
    p50Ms: at(0.5),
    p95Ms: at(0.95),
    maxMs: at(1),
    lost: sent - arrived.size,
    repeated,
  }),
);
