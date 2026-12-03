import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { connectWithSession, type TestClient } from "@eutropia/api/test-client";
import { type DelayRule, delayMs } from "@eutropia/core";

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
  /**
   * The study's delay rule. Given, each message's time is how late it arrived after it was due
   * by the rule, as with `--hold`; without it, the time from sending to arriving.
   */
  delay?: DelayRule;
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
  /** Messages that arrived with other text than was sent, as a spell-check's correction does. */
  corrected: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  /** Accepted, and never reached the partner. */
  lost: number;
  repeated: number;
  /** Connections made again after one closed, such as when a server copy stopped. */
  reconnects: number;
  /** Lines drawn by seats that can draw, such as a map task's followers, and how many were kept. */
  strokesSent: number;
  strokesSaved: number;
  /**
   * The size of the drawing a seat that draws is sent when it connects again at the end, in
   * bytes. Null when nobody draws.
   */
  strokesFrameBytes: number | null;
}

const at = (sorted: number[], fraction: number) =>
  sorted[Math.floor((sorted.length - 1) * fraction)] ?? null;

/** The longest a message can be held by a delay rule. */
function longestDelay(rule: DelayRule | undefined): number {
  if (rule?.kind === "fixed") return rule.ms;
  if (rule?.kind === "by-length") return rule.capMs;
  return 0;
}

/**
 * What everyone sends: who and when, and a word with a typo in it, which a spell-check can
 * correct. The rest of the message stays as it was, so it can still be read.
 */
const TYPO = "rigth";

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
  /** Whether this person has drawn. */
  draws: boolean;
}

type Stroke = Parameters<TestClient["stroke"]>[1];

/** A line of ten points, wandering from a random place on the map. */
function randomLine(): Stroke {
  let x = Math.random();
  let y = Math.random();
  const points: [number, number][] = [];
  for (let i = 0; i < 10; i++) {
    x = Math.min(1, Math.max(0, x + (Math.random() - 0.5) / 10));
    y = Math.min(1, Math.max(0, y + (Math.random() - 0.5) / 10));
    points.push([x, y]);
  }
  return { kind: "line", points };
}

/** The stage this person can draw on now, if any: a round where their view says they can. */
function drawingStage(client: TestClient): string | null {
  const view = client.flow.view;
  return view.kind === "activity" && view.task?.canDraw ? view.key : null;
}

/**
 * People arrive by the study's link, one after another, wait in the lobby and are matched, then
 * everyone sends a message every two seconds. Someone who can draw, as a map task's follower can,
 * also sends a line of ten points every two seconds, as people draw while they talk. Each
 * message's text starts with its sender's id and the time it was sent, on this machine's clock, so
 * delivery times need no database: this works against staging, whose database can't be reached
 * from outside. With the study's delay rule, a time is counted from when the message was due.
 *
 * A connection that closes, because a server copy stopped, connects again with its session, on
 * the next address, asking for what it missed, as the app does. A message counts as sent once the
 * server has accepted it, and as lost if it was accepted and never reached the partner.
 */
export async function throughLobby(run: LobbyRun): Promise<LobbyResult> {
  const people: Person[] = [];
  const latencies: number[] = [];
  /** What was sent, by who and when, and how long the delay rule holds it. */
  const sentTexts = new Map<string, { text: string; dueMs: number }>();
  let corrected = 0;
  const accepted = new Set<string>();
  const arrived = new Set<string>();
  let repeated = 0;
  let reconnects = 0;
  let over = false;
  const clients: TestClient[] = [];
  const strokeIds = new Set<string>();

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
        const [, from, time] = /^([^:]+):(\d+)/.exec(item.delivery.text) ?? [];
        if (from === person.id) return;
        const sent = sentTexts.get(`${from}:${time}`);
        if (sent && sent.text !== item.delivery.text) corrected++;
        latencies.push(Date.now() - Number(time) - (sent?.dueMs ?? 0));
        arrived.add(item.delivery.messageId);
      };
      clients.push(client);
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
      draws: false,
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
  await Promise.all([
    ...chatting.map(async (person) => {
      await sleep(Math.random() * 2000);
      while (Date.now() < stopAt) {
        // Someone whose connection is down doesn't send until it's back, as in the app.
        const client = person.client;
        if (client) {
          const said = `${person.id}:${Date.now()}`;
          const text = `${said} turn ${TYPO}`;
          sentTexts.set(said, { text, dueMs: run.delay ? delayMs(run.delay, text) : 0 });
          client.send(text).then(
            ({ messageId }) => accepted.add(messageId),
            () => {},
          );
        }
        await sleep(2000);
      }
    }),
    ...chatting.map(async (person) => {
      await sleep(Math.random() * 2000);
      while (Date.now() < stopAt) {
        const client = person.client;
        const stage = client && drawingStage(client);
        if (client && stage) {
          strokeIds.add(client.stroke(stage, randomLine()));
          person.draws = true;
        }
        await sleep(2000);
      }
    }),
  ]);
  // Time for the last messages to arrive.
  await sleep(3000 + longestDelay(run.delay));
  over = true;
  for (const person of people) person.client?.close();

  // Someone who draws and connects again is sent their whole drawing. Measure how big that is.
  let strokesFrameBytes: number | null = null;
  const drawer = chatting.find((person) => person.draws);
  if (drawer) {
    const again = await connectWithSession(run.urls[drawer.home] ?? "", drawer.session);
    await again.waitForOther((message) => message.type === "strokes", 10_000);
    const frame = again.frames.find((text) => text.startsWith('{"type":"strokes"'));
    strokesFrameBytes = frame === undefined ? null : Buffer.byteLength(frame);
    again.close();
  }

  latencies.sort((x, y) => x - y);
  const waits = chatting.map((person) => person.matchedAfterMs ?? 0).sort((x, y) => x - y);
  return {
    people: people.length,
    matched: chatting.length,
    matchP50Ms: at(waits, 0.5),
    matchP95Ms: at(waits, 0.95),
    sent: accepted.size,
    received: latencies.length,
    corrected,
    p50Ms: at(latencies, 0.5),
    p95Ms: at(latencies, 0.95),
    maxMs: at(latencies, 1),
    lost: [...accepted].filter((messageId) => !arrived.has(messageId)).length,
    repeated,
    reconnects,
    strokesSent: strokeIds.size,
    strokesSaved: new Set(
      clients.flatMap((client) =>
        client.others.flatMap((message) =>
          message.type === "saved" && strokeIds.has(message.clientId) ? [message.clientId] : [],
        ),
      ),
    ).size,
    strokesFrameBytes,
  };
}
