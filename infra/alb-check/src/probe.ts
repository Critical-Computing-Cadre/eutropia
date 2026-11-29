/**
 * Talks to the check's stack from outside, the way two participants would, and prints what it saw.
 *
 *   node src/probe.ts <url> <link for a> <link for b> [minutes]
 *
 * Seat a stays connected the whole time and sends a message every five seconds. Seat b connects,
 * and every minute drops its connection on purpose, waits ten seconds, and comes back asking for
 * what it missed. Any connection that closes by itself is counted and reopened. At the end, b
 * should have every message a sent, once each.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { connect, type TestClient } from "@eutropia/api/test-client";

const [url, linkA, linkB, minutes = "30"] = process.argv.slice(2);
if (!url || !linkA || !linkB) {
  throw new Error("Usage: node src/probe.ts <url> <link for a> <link for b> [minutes]");
}
const stopAt = Date.now() + Number(minutes) * 60_000;
const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

/** A seat that reopens its connection whenever it closes, picking up from the last number. */
function seat(name: string, link: string) {
  const state = {
    client: null as TestClient | null,
    lastSeq: 0,
    texts: [] as string[],
    unplanned: 0,
    opened: 0,
    longestMs: 0,
    planned: false,
  };
  async function open(): Promise<void> {
    const openedAt = Date.now();
    const client = await connect(url as string, link, state.lastSeq);
    state.client = client;
    state.opened++;
    client.onItem = (item) => {
      state.lastSeq = item.seq;
      if (item.delivery.fromRole !== client.role) state.texts.push(item.delivery.text);
    };
    // Anything that arrived before onItem was set.
    for (const item of client.items) client.onItem(item);
    void client.closed.then(async () => {
      state.longestMs = Math.max(state.longestMs, Date.now() - openedAt);
      if (state.planned || Date.now() > stopAt) return;
      state.unplanned++;
      log(
        `${name}: connection closed by itself after ${Math.round((Date.now() - openedAt) / 1000)} s`,
      );
      await reopen();
    });
  }
  async function reopen(): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await open();
        return;
      } catch (error) {
        log(`${name}: couldn't reconnect (try ${attempt}): ${(error as Error).message}`);
        await sleep(Math.min(attempt, 10) * 1000);
      }
    }
  }
  return { state, open, reopen };
}

const a = seat("a", linkA);
const b = seat("b", linkB);
await a.open();
await b.open();
log(`both connected through ${url}`);

const sent: string[] = [];
let n = 0;
const sending = (async () => {
  while (Date.now() < stopAt) {
    const text = `m${n++} ${Date.now()}`;
    try {
      // Without waiting for the answer: if the connection is down this one is simply not sent.
      if (a.state.client) {
        void a.state.client.send(text);
        sent.push(text);
      }
    } catch {
      log("a: couldn't send (connection down)");
    }
    await sleep(5000);
  }
})();

const dropping = (async () => {
  let round = 0;
  while (Date.now() < stopAt - 30_000) {
    await sleep(60_000);
    round++;
    b.state.planned = true;
    b.state.client?.close();
    await sleep(10_000);
    b.state.planned = false;
    const before = b.state.texts.length;
    await b.reopen();
    await sleep(2000);
    log(`b: round ${round}, came back and got ${b.state.texts.length - before} missed message(s)`);
  }
})();

await Promise.all([sending, dropping]);
await sleep(5000);

const got = new Set(b.state.texts);
const missing = sent.filter((text) => !got.has(text));
const repeated = b.state.texts.length - got.size;
a.state.planned = true;
b.state.planned = true;
a.state.client?.close();
b.state.client?.close();
console.log(
  JSON.stringify({
    minutes: Number(minutes),
    sent: sent.length,
    received: got.size,
    missing: missing.length,
    repeated,
    aConnections: a.state.opened,
    aClosedByItself: a.state.unplanned,
    bConnections: b.state.opened,
    bClosedByItself: b.state.unplanned,
  }),
);
