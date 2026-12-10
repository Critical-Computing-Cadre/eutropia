import type { ServerMessage } from "@eutropia/core";
import type { Database, Transaction } from "@eutropia/db";
import type { SeatFeatures } from "@eutropia/features";
import { sql } from "drizzle-orm";
import type { WSContext } from "hono/ws";
import { z } from "zod";

/** The Postgres channel for things that aren't saved as items: who's online, who's typing. */
export const LIVE_NEWS = "eutropia_live";

/** What copies tell each other on `LIVE_NEWS`. */
export const liveNewsSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("presence"),
    worldId: z.string(),
    seat: z.string(),
    online: z.boolean(),
  }),
  z.object({
    kind: z.literal("typing"),
    worldId: z.string(),
    seat: z.string(),
    channel: z.string(),
    on: z.boolean(),
  }),
  /** A seat's place in the flow has changed. Whoever holds the seat reads the rest. */
  z.object({ kind: z.literal("flow"), worldId: z.string(), seatId: z.string() }),
  /**
   * Something has changed for one person: their place before they have a seat, or that they
   * now have one. Their connections read the rest.
   */
  z.object({ kind: z.literal("person"), participantId: z.string() }),
  /** A seat has a new set of suggested replies. Its connections read it themselves. */
  z.object({ kind: z.literal("suggestions"), seatId: z.string() }),
  /** A message's reactions have changed. Its world's connections read them themselves. */
  z.object({ kind: z.literal("reactions"), worldId: z.string(), messageId: z.string() }),
]);
export type LiveNews = z.infer<typeof liveNewsSchema>;

/** What copies tell each other when a seat has a new numbered item. Never the words. */
export const seatNewsSchema = z.object({
  seatId: z.string(),
  worldId: z.string(),
  seq: z.number(),
});

/** One open connection that has said hello. */
export interface Connection {
  socket: WSContext;
  /** This connection's row in `connections`. */
  id: string;
  sessionId: string;
  /** The person this connection is. Several people can hold one seat only through a testing link. */
  participantId: string;
  /** The seat they hold, with its world and its key. All null until they're matched. */
  seatId: string | null;
  worldId: string | null;
  seat: string | null;
  /** What this seat can see or do. Nothing a feature covers is sent to a seat that has it off. */
  features: SeatFeatures;
  /** Channel ids by key, for this world. */
  channels: Map<string, string>;
  /** The number of the last item sent down this connection. */
  sentSeq: number;
  /** The version of the seat's place in the flow last sent down this connection. */
  sentFlow: number;
  /** Items go out one batch after another, so they arrive in order. */
  sending: Promise<void>;
  /** Nothing numbered is sent before `ready`. */
  ready: boolean;
  /** What this connection has been told about who's online, so it isn't told twice. */
  online: Map<string, boolean>;
  /** The channels this connection is typing in. */
  typing: Set<string>;
  /** Set once its departure has been recorded, so it's never recorded twice. */
  left: boolean;
  /** Set once this person has been shown their ending. Nothing they send after that is taken. */
  over: boolean;
  /** The round whose drawing was last sent down this connection, so it's sent once a round. */
  strokesSent: string | null;
}

/** Who is connected to this copy of the server. */
export class Hub {
  readonly #bySeat = new Map<string, Set<Connection>>();
  readonly #byWorld = new Map<string, Set<Connection>>();
  readonly #byParticipant = new Map<string, Set<Connection>>();

  /** Also called again when a connection gains its seat, to file it under the seat. */
  add(connection: Connection): void {
    addTo(this.#byParticipant, connection.participantId, connection);
    if (connection.seatId) addTo(this.#bySeat, connection.seatId, connection);
    if (connection.worldId) addTo(this.#byWorld, connection.worldId, connection);
  }

  remove(connection: Connection): void {
    removeFrom(this.#byParticipant, connection.participantId, connection);
    if (connection.seatId) removeFrom(this.#bySeat, connection.seatId, connection);
    if (connection.worldId) removeFrom(this.#byWorld, connection.worldId, connection);
  }

  ofParticipant(participantId: string): Connection[] {
    return [...(this.#byParticipant.get(participantId) ?? [])];
  }

  ofSeat(seatId: string): Connection[] {
    return [...(this.#bySeat.get(seatId) ?? [])];
  }

  ofWorld(worldId: string): Connection[] {
    return [...(this.#byWorld.get(worldId) ?? [])];
  }

  /** Connections whose person hasn't been given a seat, as far as this copy knows. */
  unseated(): Connection[] {
    return this.all().filter((connection) => connection.seatId === null);
  }

  seatIds(): string[] {
    return [...this.#bySeat.keys()];
  }

  all(): Connection[] {
    return [...this.#byParticipant.values()].flatMap((set) => [...set]);
  }
}

function addTo(map: Map<string, Set<Connection>>, key: string, connection: Connection): void {
  const set = map.get(key) ?? new Set();
  set.add(connection);
  map.set(key, set);
}

function removeFrom(map: Map<string, Set<Connection>>, key: string, connection: Connection): void {
  const set = map.get(key);
  if (!set) return;
  set.delete(connection);
  if (set.size === 0) map.delete(key);
}

const OPEN = 1;

/** Sends one message, if the socket is still open. */
export function tell(socket: WSContext, message: ServerMessage): void {
  if (socket.readyState === OPEN) {
    socket.send(JSON.stringify(message));
  }
}

/** Tells every copy of the server. Inside a transaction, it's sent when the transaction commits. */
export async function announce(db: Database | Transaction, news: LiveNews): Promise<void> {
  await db.execute(sql`select pg_notify(${LIVE_NEWS}, ${JSON.stringify(news)})`);
}
