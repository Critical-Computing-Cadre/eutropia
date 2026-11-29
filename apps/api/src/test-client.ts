import { randomUUID } from "node:crypto";
import { type Item, PING_EVERY_MS, type ServerMessage, serverMessageSchema } from "@eutropia/core";
import WebSocket from "ws";

/** A small client for the tests and the load tool. It does what the app does, without a screen. */
export interface TestClient {
  role: string;
  /** The server's time when it said this client could start. */
  serverTime: string;
  /** The seat's newest number when the client connected. */
  readyAt: number;
  /** Every numbered item, in the order it arrived. The sender's own messages are among them. */
  items: Item[];
  /** Every other kind of message from the server, in order. */
  others: ServerMessage[];
  send(text: string, clientId?: string): Promise<{ messageId: string }>;
  /** Sends anything at all down the socket, for testing what the server refuses. */
  sendRaw(message: unknown): void;
  typing(on: boolean): void;
  /** Waits for a number of items, optionally only those from one role. */
  waitForItems(count: number, withinMs: number, fromRole?: string): Promise<Item[]>;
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
    role: "",
    serverTime: "",
    readyAt: 0,
    items: [],
    others: [],
    send(text, clientId = randomUUID()) {
      return new Promise((resolve) => {
        accepted.set(clientId, resolve);
        client.sendRaw({ type: "send", channel: "main", clientId, text });
      });
    },
    sendRaw(message) {
      socket.send(JSON.stringify(message));
    },
    typing(on) {
      client.sendRaw({ type: "typing", channel: "main", on });
    },
    waitForItems(count, withinMs, fromRole) {
      const matching = () =>
        fromRole
          ? client.items.filter((item) => item.delivery.fromRole === fromRole)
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
      const message = serverMessageSchema.parse(JSON.parse(String(data)));
      if (message.type === "item") {
        const { type: _type, ...item } = message;
        client.items.push(item);
        client.onItem?.(item);
      } else {
        client.others.push(message);
        if (message.type === "ready") {
          client.role = message.role;
          client.serverTime = message.now;
          client.readyAt = message.seq;
          resolve(client);
        } else if (message.type === "accepted") {
          accepted.get(message.clientId)?.({ messageId: message.messageId });
          accepted.delete(message.clientId);
        } else if (message.type === "error" && client.role === "") {
          reject(new Error(`The server refused the connection: ${message.code}.`));
        }
      }
      for (const check of watchers) check();
    });
  });
}
