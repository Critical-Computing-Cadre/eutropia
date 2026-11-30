import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { connectWithSession, type TestClient } from "@eutropia/api/test-client";

export interface LobbyRun {
  /** The server's addresses. People are spread across them, one after another. */
  urls: string[];
  /** The launch's code, from its link. */
  code: string;
  pairs: number;
  /** How long everyone chats, once all are matched. */
  seconds: number;
  /** Prolific IDs to arrive with, for a study that recruits from Prolific. */
  prolific?: boolean;
}

export interface LobbyResult {
  people: number;
  matched: number;
  /** From arriving at the link to being put in a chat. */
  matchP50Ms: number | null;
  matchP95Ms: number | null;
  /** Messages the server accepted. */
  sent: number;
  received: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  /** Accepted, and never reached the partner. */
  lost: number;
  repeated: number;
  /** Connections made again after one closed, such as when a server copy stopped. */
  reconnects: number;
}

const at = (sorted: number[], fraction: number) =>
  sorted[Math.floor((sorted.length - 1) * fraction)] ?? null;

/** Opens the study's link as the app does, and returns the session it gives. */
async function arrive(url: string, code: string, pid: string | null): Promise<string> {
  const response = await fetch(`${url}/enter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ study: code, ...(pid ? { prolific: { pid } } : {}) }),
  });
  const body = (await response.json()) as { session?: string; error?: string };
  if (!body.session) {
    throw new Error(`The link was refused: ${response.status} ${body.error ?? ""}`);
  }
  return body.session;
}

interface Person {
  id: string;
  session: string;
  /** Which address to try first. */
  home: number;
  client: TestClient | null;
  matchedAfterMs: number | null;
  /** The highest item number seen, so a new connection asks only for what was missed. */
  lastSeq: number;
  numbers: Set<number>;
}

/**
 * People arrive by the study's link, one after another, wait in the lobby and are matched, then
 * everyone sends a message every two seconds. Each message's text is its sender's id and the time
 * it was sent, on this machine's clock, so delivery times need no database: this works against
 * staging, whose database can't be reached from outside.
 *
 * A connection that closes, because a server copy stopped, connects again with its session, on
 * the next address, asking for what it missed, as the app does. A message counts as sent once the
 * server has accepted it, and as lost if it was accepted and never reached the partner.
 */
export async function throughLobby(run: LobbyRun): Promise<LobbyResult> {
  const people: Person[] = [];
  const latencies: number[] = [];
  const accepted = new Set<string>();
  const arrived = new Set<string>();
  let repeated = 0;
  let reconnects = 0;
  let over = false;

  /** Connects, and connects again each time the connection closes, until the run is over. */
  async function stayConnected(person: Person): Promise<void> {
    let connectedBefore = false;
    for (let attempt = 0; !over; attempt++) {
      const url = run.urls[(person.home + attempt) % run.urls.length] ?? "";
      let client: TestClient;
      try {
        client = await connectWithSession(url, person.session, person.lastSeq);
      } catch {
        await sleep(500);
        continue;
      }
      client.onItem = (item) => {
        if (person.numbers.has(item.seq)) repeated++;
        person.numbers.add(item.seq);
        person.lastSeq = Math.max(person.lastSeq, item.seq);
        const [from, time] = item.delivery.text.split(":");
        if (from === person.id) return;
        latencies.push(Date.now() - Number(time));
        arrived.add(item.delivery.messageId);
      };
      if (connectedBefore) reconnects++;
      connectedBefore = true;
      person.client = client;
      await client.closed;
      person.client = null;
      // Closed by this run at its end, not by the server.
      if (over) return;
    }
  }

  for (let i = 0; i < run.pairs * 2; i++) {
    const id = randomUUID().slice(0, 8);
    const started = Date.now();
    const home = i % run.urls.length;
    const session = await arrive(
      run.urls[home] ?? "",
      run.code,
      run.prolific ? `load-${id}` : null,
    );
    const person: Person = {
      id,
      session,
      home,
      client: null,
      matchedAfterMs: null,
      lastSeq: 0,
      numbers: new Set(),
    };
    people.push(person);
    void stayConnected(person);
    void (async () => {
      while (!over && person.client?.flow.view.kind !== "activity") await sleep(20);
      if (!over) person.matchedAfterMs = Date.now() - started;
    })();
  }

  // Everyone matched, or a minute, whichever is first.
  const giveUpAt = Date.now() + 60_000;
  while (people.some((person) => person.matchedAfterMs === null) && Date.now() < giveUpAt) {
    await sleep(100);
  }
  const chatting = people.filter((person) => person.matchedAfterMs !== null);

  const stopAt = Date.now() + run.seconds * 1000;
  await Promise.all(
    chatting.map(async (person) => {
      await sleep(Math.random() * 2000);
      while (Date.now() < stopAt) {
        // Someone whose connection is down doesn't send until it's back, as in the app.
        const client = person.client;
        if (client) {
          client.send(`${person.id}:${Date.now()}`).then(
            ({ messageId }) => accepted.add(messageId),
            () => {},
          );
        }
        await sleep(2000);
      }
    }),
  );
  // Time for the last messages to arrive.
  await sleep(3000);
  over = true;
  for (const person of people) person.client?.close();

  latencies.sort((x, y) => x - y);
  const waits = chatting.map((person) => person.matchedAfterMs ?? 0).sort((x, y) => x - y);
  return {
    people: people.length,
    matched: chatting.length,
    matchP50Ms: at(waits, 0.5),
    matchP95Ms: at(waits, 0.95),
    sent: accepted.size,
    received: latencies.length,
    p50Ms: at(latencies, 0.5),
    p95Ms: at(latencies, 0.95),
    maxMs: at(latencies, 1),
    lost: [...accepted].filter((messageId) => !arrived.has(messageId)).length,
    repeated,
    reconnects,
  };
}
