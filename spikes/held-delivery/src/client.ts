import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import type { Delivery } from "./protocol.ts";

export type { Delivery };

/** A small client for the tests and the load measurement. */
export interface TestClient {
  send(text: string, clientId?: string): Promise<{ messageId: string }>;
  /** The server's time when it said this client could start. */
  serverTime: string;
  /** Deliveries, in the order they arrived. */
  received: Delivery[];
  waitFor(count: number, timeoutMs: number): Promise<Delivery[]>;
  /** Called for each delivery as it arrives. */
  onDelivery?: (delivery: Delivery) => void;
  close(): void;
}

export function connect(
  url: string,
  world: string,
  seat: string,
  after?: string,
): Promise<TestClient> {
  const query = new URLSearchParams({ world, seat });
  if (after) query.set("after", after);
  const socket = new WebSocket(`${url}/ws?${query}`);
  const waiting = new Map<string, (accepted: { messageId: string }) => void>();
  const watchers = new Set<() => void>();

  const client: TestClient = {
    received: [],
    serverTime: "",
    send(text, clientId = randomUUID()) {
      return new Promise((resolve) => {
        waiting.set(clientId, resolve);
        socket.send(JSON.stringify({ type: "send", clientId, text }));
      });
    },
    waitFor(count, timeoutMs) {
      return new Promise((resolve, reject) => {
        const check = () => {
          if (client.received.length < count) return;
          clearTimeout(timer);
          watchers.delete(check);
          resolve(client.received.slice(0, count));
        };
        const timer = setTimeout(() => {
          watchers.delete(check);
          reject(
            new Error(
              `Waited ${timeoutMs} ms for ${count} deliveries and got ${client.received.length}.`,
            ),
          );
        }, timeoutMs);
        watchers.add(check);
        check();
      });
    },
    close() {
      socket.close();
    },
  };

  return new Promise((resolve, reject) => {
    socket.on("error", reject);
    socket.on("message", (data) => {
      const message = JSON.parse(String(data));
      if (message.type === "ready") {
        client.serverTime = message.now;
        resolve(client);
      } else if (message.type === "accepted") {
        waiting.get(message.clientId)?.({ messageId: message.messageId });
        waiting.delete(message.clientId);
      } else if (message.type === "delivery") {
        client.received.push(message);
        client.onDelivery?.(message);
        for (const check of watchers) check();
      }
    });
  });
}
