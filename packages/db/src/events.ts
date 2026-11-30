import { type EventPayload, type EventType, eventPayloadSchemas } from "@eutropia/core";
import type { Database, Transaction } from "./client.ts";
import { events } from "./schema.ts";

export interface NewEvent<T extends EventType> {
  type: T;
  payload: EventPayload<T>;
  worldId?: string | null;
  seatId?: string | null;
  participantId?: string | null;
  /** Made by whoever caused the event. A repeat of the same id is ignored. */
  clientId?: string | null;
}

/**
 * The one way events get written. Checks the payload against the catalog in core, so nothing
 * malformed reaches the log. Returns null if this was a repeat of an event already recorded.
 * The time is the database's, never the caller's.
 */
export async function recordEvent<T extends EventType>(
  db: Database | Transaction,
  event: NewEvent<T>,
): Promise<{ id: number } | null> {
  const payload = eventPayloadSchemas[event.type].parse(event.payload);

  const [row] = await db
    .insert(events)
    .values({ ...event, payload })
    .onConflictDoNothing({ target: events.clientId })
    .returning({ id: events.id });

  return row ?? null;
}

/** Several events in one trip to the database. Each is checked like any other. */
export async function recordEvents(
  db: Database | Transaction,
  many: { [T in EventType]: NewEvent<T> }[EventType][],
): Promise<void> {
  if (many.length === 0) return;
  const rows = many.map((event) => ({
    ...event,
    payload: eventPayloadSchemas[event.type].parse(event.payload),
  }));
  await db.insert(events).values(rows).onConflictDoNothing({ target: events.clientId });
}
