import { serve, upgradeWebSocket, type WebSocketServerLike } from "@hono/node-server";
import type { DelayRule } from "@moshi/core";
import { Hono } from "hono";
import type { WSContext } from "hono/ws";
import postgres from "postgres";
import { WebSocketServer } from "ws";
import {
  type Delivery,
  NOTIFY_CHANNEL,
  releasedSchema,
  type ServerMessage,
  sendSchema,
} from "./protocol.ts";
import { acceptMessage, addSeat, readDelivery, releaseDue, releasedSince } from "./store.ts";

export interface ServerOptions {
  port: number;
  databaseUrl: string;
  rule: DelayRule;
  /** How often this copy looks for held messages another copy left behind. */
  sweepMs: number;
}

/** One open connection, and what it has already been sent. */
interface Connection {
  socket: WSContext;
  sent: Set<string>;
}

export async function startServer(
  options: ServerOptions,
): Promise<{ port: number; close(): Promise<void> }> {
  const sql = postgres(options.databaseUrl, { max: 10, onnotice: () => {} });
  /** Who is connected to this copy, by world and seat. */
  const connections = new Map<string, Set<Connection>>();
  const timers = new Set<NodeJS.Timeout>();
  let closed = false;

  const key = (world: string, seat: string) => `${world}\n${seat}`;

  function push(connection: Connection, delivery: Delivery & { id: string }): void {
    if (connection.sent.has(delivery.id)) return;
    connection.sent.add(delivery.id);
    const { id: _id, ...message } = delivery;
    connection.socket.send(JSON.stringify(message satisfies ServerMessage));
  }

  // Deliveries are sent one after another, so they reach a client in the order they were released.
  let queue: Promise<void> = Promise.resolve();
  function inOrder(work: () => Promise<void>): void {
    queue = queue.then(work).catch((error) => {
      if (!closed) console.error("A delivery failed to send:", error);
    });
  }

  async function release(): Promise<void> {
    if (closed) return;
    try {
      await releaseDue(sql);
    } catch (error) {
      if (!closed) console.error("Releasing held messages failed:", error);
    }
  }

  function releaseAt(due: Date): void {
    // A moment late, so the database agrees it's due. The regular look catches anything missed.
    const timer = setTimeout(
      () => {
        timers.delete(timer);
        void release();
      },
      Math.max(0, due.getTime() - Date.now()) + 2,
    );
    timers.add(timer);
  }

  const listener = await sql.listen(NOTIFY_CHANNEL, (payload) => {
    const released = releasedSchema.parse(JSON.parse(payload));
    const here = connections.get(key(released.world, released.seat));
    if (!here || here.size === 0) return;
    inOrder(async () => {
      const delivery = await readDelivery(sql, released.id);
      if (!delivery) return;
      for (const connection of here) push(connection, delivery);
    });
  });

  const sweep = setInterval(() => void release(), options.sweepMs);

  const app = new Hono();
  app.get("/health", (c) => c.text("ok"));
  app.get(
    "/ws",
    upgradeWebSocket((c) => {
      const world = c.req.query("world") ?? "";
      const seat = c.req.query("seat") ?? "";
      const after = c.req.query("after");
      const place = key(world, seat);
      let connection: Connection | undefined;
      // One person's messages are accepted one after another, in the order they came down the
      // socket. Otherwise a burst could be recorded, and so delivered, out of order.
      let accepting: Promise<void> = Promise.resolve();

      return {
        onOpen(_event, socket) {
          if (!world || !seat) {
            socket.close(1008, "world and seat are required");
            return;
          }
          const mine: Connection = { socket, sent: new Set() };
          connection = mine;
          const here = connections.get(place) ?? new Set();
          here.add(mine);
          connections.set(place, here);
          inOrder(async () => {
            await addSeat(sql, world, seat);
            if (after) {
              for (const delivery of await releasedSince(sql, world, seat, new Date(after))) {
                push(mine, delivery);
              }
            }
            // Tells the client it can start: its seat is known to every copy.
            // It carries the server's time, so a client never has to trust its own clock.
            socket.send(JSON.stringify({ type: "ready", now: new Date().toISOString() }));
          });
        },
        onMessage(event, socket) {
          const parsed = sendSchema.safeParse(JSON.parse(String(event.data)));
          if (!parsed.success) return;
          const { clientId, text } = parsed.data;
          accepting = accepting.then(() => accept(clientId, text, socket));
        },
        onClose() {
          if (connection) connections.get(place)?.delete(connection);
        },
      };

      async function accept(clientId: string, text: string, socket: WSContext): Promise<void> {
        try {
          const accepted = await acceptMessage(sql, options.rule, {
            world,
            seat,
            clientId,
            text,
          });
          for (const due of accepted.dueAt) releaseAt(due);
          socket.send(
            JSON.stringify({
              type: "accepted",
              clientId,
              messageId: accepted.messageId,
            } satisfies ServerMessage),
          );
        } catch (error) {
          if (!closed) console.error("Accepting a message failed:", error);
        }
      }
    }),
  );

  const sockets = new WebSocketServer({ noServer: true });
  const { server, port } = await new Promise<{ server: ReturnType<typeof serve>; port: number }>(
    (resolve) => {
      const started = serve(
        // The cast is for a mismatch between the two libraries' types under our strict settings
        // (`noServer` is optional in ws and required in Hono's). The value is the documented one.
        {
          fetch: app.fetch,
          port: options.port,
          websocket: { server: sockets as unknown as WebSocketServerLike },
        },
        (info) => resolve({ server: started, port: info.port }),
      );
    },
  );

  return {
    port,
    async close() {
      closed = true;
      clearInterval(sweep);
      for (const timer of timers) clearTimeout(timer);
      for (const client of sockets.clients) client.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await listener.unlisten();
      await sql.end({ timeout: 2 });
    },
  };
}
