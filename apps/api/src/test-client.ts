import { randomUUID } from "node:crypto";
import {
  type Flow,
  type Item,
  PING_EVERY_MS,
  type ServerMessage,
  serverMessageSchema,
} from "@eutropia/core";
import type { Stroke } from "@eutropia/tasks";
import WebSocket from "ws";

/** A small client for the tests and the load tool. It does what the app does, without a screen. */
export interface TestClient {
  /** The seat's key, or null for someone who hasn't been matched. Follows the newest `ready`. */
  seat: string | null;
  /** The server's time when it said this client could start. */
  serverTime: string;
  /** The seat's newest number when the client connected. */
  readyAt: number;
  /** What this seat can see and do, as the server said when it connected. */
  features: Record<string, boolean>;
  /** Every numbered item, in the order it arrived. The sender's own messages are among them. */
  items: Item[];
  /** Every other kind of message from the server, in order. */
  others: ServerMessage[];
  /** The seat's place in the flow, as last told. */
  flow: Flow;
  /** Waits until the seat is on a stage, by key. */
  waitForStage(key: string, withinMs: number): Promise<Flow>;
  continueFrom(stage: string): void;
  decline(stage: string): void;
  /** Every frame the server sent, as it came. */
  frames: string[];
  answer(stage: string, values: Record<string, string | number | Record<string, number>>): void;
  /**
   * Answers a check with the key of one of its options. `tryNumber` is the try being answered;
   * left out, it's the next one, as the app works it out from the check on screen, or 1.
   */
  check(stage: string, option: string, tryNumber?: number): void;
  /**
   * Gets past a check: tries each option in turn, as long as it has tries, and once it's out of
   * them and shown the answer, presses Continue. Waits until the seat is off the check. A check
   * the seat doesn't see is passed by the server: with `skippedTo`, a seat that arrives there
   * instead of at the check is done.
   */
  passCheck(stage: string, options: string[], withinMs: number, skippedTo?: string): Promise<void>;
  /** Presses Finish in a round. */
  finish(stage: string): void;
  /** Sends one stroke of a drawing. Returns its client id. */
  stroke(stage: string, stroke: Stroke, clientId?: string): string;
  /** Every drawing the server sent this seat back, in order. */
  strokes: { stage: string; items: Stroke[] }[];
  /** Sends a message. With `stage`, it's for that stage only, as the app sends it. */
  send(
    text: string,
    clientId?: string,
    stage?: string,
    replyTo?: string,
  ): Promise<{ messageId: string }>;
  /** Sends anything at all down the socket, for testing what the server refuses. */
  sendRaw(message: unknown): void;
  typing(on: boolean): void;
  /** Waits for a number of items, optionally only those from one seat. */
  waitForItems(count: number, withinMs: number, fromSeat?: string): Promise<Item[]>;
  /** Waits for a message that isn't an item, such as presence or typing. */
  waitForOther(
    match: (message: ServerMessage) => boolean,
    withinMs: number,
  ): Promise<ServerMessage>;
  /** Called for each item as it arrives. */
  onItem?: (item: Item) => void;
  /** Stops saying "still here" without closing, like a laptop with its lid shut. */
  stopAnswering(): void;
  closed: Promise<void>;
  close(): void;
}

/** Opens a link the way the app does: swaps it for a session, then says hello on a socket. */
export async function connect(
  baseUrl: string,
  link: string,
  after = 0,
  pingEveryMs = PING_EVERY_MS,
): Promise<TestClient> {
  const entered = await fetch(`${baseUrl}/enter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ link }),
  });
  if (!entered.ok) throw new Error(`The link was refused (${entered.status}).`);
  const { session } = (await entered.json()) as { session: string };
  return connectWithSession(baseUrl, session, after, pingEveryMs);
}

/** What `POST /enter` gives back when it lets someone in. */
export interface EnteredBody {
  session: string;
  seat: string | null;
  title: string;
  accent: string;
  resumed: boolean;
  study: string | null;
}

/**
 * Opens a study's link the way the app does, with the session the browser kept, if it kept one.
 * Returns the answer whatever it was, so a test can look at a refusal too.
 */
export async function enterByStudy(
  baseUrl: string | { url: string },
  study: string,
  session?: string,
  prolific?: { pid: string; study?: string; session?: string },
): Promise<{ status: number; body: unknown }> {
  const url = typeof baseUrl === "string" ? baseUrl : baseUrl.url;
  const response = await fetch(`${url}/enter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ study, session, prolific }),
  });
  return { status: response.status, body: await response.json() };
}

/** Posts what the app sends to a study's link, as given: for ids from more than one source. */
export async function enterWith(
  baseUrl: string | { url: string },
  body: {
    study: string;
    session?: string | undefined;
    prolific?: { pid: string } | undefined;
    link?: { id: string } | undefined;
  },
): Promise<{ status: number; body: unknown }> {
  const url = typeof baseUrl === "string" ? baseUrl : baseUrl.url;
  const response = await fetch(`${url}/enter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

export function connectWithSession(
  baseUrl: string,
  session: string,
  after = 0,
  pingEveryMs = PING_EVERY_MS,
): Promise<TestClient> {
  const socket = new WebSocket(`${baseUrl.replace(/^http/, "ws")}/ws`);
  const accepted = new Map<string, (result: { messageId: string }) => void>();
  const watchers = new Set<() => void>();
  let pings: NodeJS.Timeout | undefined;
  let whenClosed: () => void = () => {};

  function waitUntil<T>(find: () => T | undefined, withinMs: number, what: string): Promise<T> {
    return new Promise((resolve, reject) => {
      const check = () => {
        const found = find();
        if (found === undefined) return;
        clearTimeout(timer);
        watchers.delete(check);
        resolve(found);
      };
      const timer = setTimeout(() => {
        watchers.delete(check);
        reject(new Error(`Waited ${withinMs} ms for ${what}.`));
      }, withinMs);
      watchers.add(check);
      check();
    });
  }

  const client: TestClient = {
    seat: "",
    serverTime: "",
    readyAt: 0,
    features: {},
    items: [],
    others: [],
    flow: {
      version: 0,
      now: "",
      view: { key: "", kind: "waiting", step: 1, of: 1 },
      partner: { state: "here" },
      notice: null,
    },
    waitForStage(key, withinMs) {
      return waitUntil(
        () => (client.flow.view.key === key ? client.flow : undefined),
        withinMs,
        `the stage ${key}, and was on ${client.flow.view.key}`,
      );
    },
    continueFrom(stage) {
      client.sendRaw({ type: "continue", stage });
    },
    decline(stage) {
      client.sendRaw({ type: "decline", stage });
    },
    frames: [],
    answer(stage, values) {
      client.sendRaw({ type: "answers", stage, values });
    },
    check(stage, option, tryNumber) {
      const { view } = client.flow;
      const next =
        view.kind === "check" && view.key === stage ? view.tries - view.triesLeft + 1 : 1;
      client.sendRaw({ type: "check", stage, option, try: tryNumber ?? next });
    },
    async passCheck(stage, options, withinMs, skippedTo) {
      await waitUntil(
        () =>
          client.flow.view.key === stage || client.flow.view.key === skippedTo ? true : undefined,
        withinMs,
        `the check ${stage}${skippedTo ? ` or ${skippedTo}` : ""}, and was on ${client.flow.view.key}`,
      );
      if (client.flow.view.key === skippedTo) return;
      for (const option of options) {
        const { view, version } = client.flow;
        if (view.key !== stage || view.kind !== "check" || view.triesLeft === 0) break;
        client.check(stage, option);
        await waitUntil(
          () => (client.flow.version > version ? true : undefined),
          withinMs,
          `an answer to the check ${stage}`,
        );
      }
      if (client.flow.view.key !== stage) return;
      client.continueFrom(stage);
      await waitUntil(
        () => (client.flow.view.key !== stage ? true : undefined),
        withinMs,
        `the stage after the check ${stage}`,
      );
    },
    finish(stage) {
      client.sendRaw({ type: "finish", stage });
    },
    stroke(stage, stroke, clientId = randomUUID()) {
      client.sendRaw({ type: "stroke", stage, clientId, stroke });
      return clientId;
    },
    strokes: [],
    send(text, clientId = randomUUID(), stage, replyTo) {
      return new Promise((resolve) => {
        accepted.set(clientId, resolve);
        client.sendRaw({
          type: "send",
          channel: "main",
          clientId,
          text,
          ...(stage ? { stage } : {}),
          ...(replyTo ? { replyTo } : {}),
        });
      });
    },
    sendRaw(message) {
      socket.send(JSON.stringify(message));
    },
    typing(on) {
      client.sendRaw({ type: "typing", channel: "main", on });
    },
    waitForItems(count, withinMs, fromSeat) {
      const matching = () =>
        fromSeat
          ? client.items.filter((item) => item.delivery.fromSeat === fromSeat)
          : client.items;
      return waitUntil(
        () => (matching().length >= count ? matching().slice(0, count) : undefined),
        withinMs,
        `${count} items and got ${matching().length}`,
      );
    },
    waitForOther(match, withinMs) {
      return waitUntil(() => client.others.find(match), withinMs, "a message that never came");
    },
    stopAnswering() {
      clearInterval(pings);
    },
    closed: new Promise((resolve) => {
      whenClosed = resolve;
    }),
    close() {
      clearInterval(pings);
      socket.close();
    },
  };

  return new Promise((resolve, reject) => {
    socket.on("error", reject);
    socket.on("close", () => {
      clearInterval(pings);
      whenClosed();
      for (const check of watchers) check();
    });
    socket.on("open", () => {
      client.sendRaw({ type: "hello", session, after });
      pings = setInterval(() => client.sendRaw({ type: "ping" }), pingEveryMs);
    });
    socket.on("message", (data) => {
      client.frames.push(String(data));
      const message = serverMessageSchema.parse(JSON.parse(String(data)));
      if (message.type === "item") {
        const { type: _type, ...item } = message;
        client.items.push(item);
        client.onItem?.(item);
      } else {
        client.others.push(message);
        if (message.type === "flow") {
          const { type: _type, ...flow } = message;
          client.flow = flow;
        } else if (message.type === "ready") {
          client.flow = message.flow;
          client.seat = message.seat;
          client.features = message.features;
          client.serverTime = message.now;
          client.readyAt = message.seq;
          resolve(client);
        } else if (message.type === "strokes") {
          client.strokes.push({ stage: message.stage, items: message.items });
        } else if (message.type === "accepted") {
          accepted.get(message.clientId)?.({ messageId: message.messageId });
          accepted.delete(message.clientId);
        } else if (message.type === "error" && client.seat === "") {
          reject(new Error(`The server refused the connection: ${message.code}.`));
        }
      }
      for (const check of watchers) check();
    });
  });
}
