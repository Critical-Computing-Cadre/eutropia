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
  sent: number;
  received: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  lost: number;
  repeated: number;
}

const at = (sorted: number[], fraction: number) =>
  sorted[Math.floor((sorted.length - 1) * fraction)] ?? null;

/** Opens the study's link as the app does, and connects. */
async function arrive(url: string, code: string, pid: string | null): Promise<TestClient> {
  const response = await fetch(`${url}/enter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ study: code, ...(pid ? { prolific: { pid } } : {}) }),
  });
  const body = (await response.json()) as { session?: string; error?: string };
  if (!body.session)
    throw new Error(`The link was refused: ${response.status} ${body.error ?? ""}`);
  return connectWithSession(url, body.session);
}

/**
 * People arrive by the study's link, one after another, wait in the lobby and are matched, then
 * everyone sends a message every two seconds. Each message's text is its sender's id and the time
 * it was sent, on this machine's clock, so delivery times need no database: this works against
 * staging, whose database can't be reached from outside.
 */
export async function throughLobby(run: LobbyRun): Promise<LobbyResult> {
  const people: { client: TestClient; id: string; matchedAfterMs: number | null }[] = [];
  const latencies: number[] = [];
  const arrived = new Set<string>();
  let repeated = 0;
  let sent = 0;

  for (let i = 0; i < run.pairs * 2; i++) {
    const id = randomUUID().slice(0, 8);
    const url = run.urls[i % run.urls.length] ?? "";
    const started = Date.now();
    const client = await arrive(url, run.code, run.prolific ? `load-${id}` : null);
    const person = { client, id, matchedAfterMs: null as number | null };
    const numbers = new Set<number>();
    client.onItem = (item) => {
      if (numbers.has(item.seq)) repeated++;
      numbers.add(item.seq);
      const [from, time] = item.delivery.text.split(":");
      if (from === id) return;
      latencies.push(Date.now() - Number(time));
      arrived.add(item.delivery.messageId);
    };
    void (async () => {
      while (client.flow.view.kind !== "activity") await sleep(20);
      person.matchedAfterMs = Date.now() - started;
    })();
    people.push(person);
  }

  // Everyone matched, or a minute, whichever is first.
  const giveUpAt = Date.now() + 60_000;
  while (people.some((person) => person.matchedAfterMs === null) && Date.now() < giveUpAt) {
    await sleep(100);
  }
  const chatting = people.filter((person) => person.matchedAfterMs !== null);

  const stopAt = Date.now() + run.seconds * 1000;
  await Promise.all(
    chatting.map(async ({ client, id }) => {
      await sleep(Math.random() * 2000);
      while (Date.now() < stopAt) {
        sent++;
        void client.send(`${id}:${Date.now()}`);
        await sleep(2000);
      }
    }),
  );
  // Time for the last messages to arrive.
  await sleep(3000);
  for (const { client } of people) client.close();

  latencies.sort((x, y) => x - y);
  const waits = chatting.map((person) => person.matchedAfterMs ?? 0).sort((x, y) => x - y);
  return {
    people: people.length,
    matched: chatting.length,
    matchP50Ms: at(waits, 0.5),
    matchP95Ms: at(waits, 0.95),
    sent,
    received: latencies.length,
    p50Ms: at(latencies, 0.5),
    p95Ms: at(latencies, 0.95),
    maxMs: at(latencies, 1),
    lost: sent - arrived.size,
    repeated,
  };
}
