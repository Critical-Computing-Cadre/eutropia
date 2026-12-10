import {
  type Database,
  recordEvent,
  recordEvents,
  seats,
  type Transaction,
  windows,
} from "@eutropia/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { announce } from "./hub.ts";

/**
 * A scripted member's question opens a window for the person to answer it (step 7a, ADR 37). It
 * opens as its line is posted and closes at its time, whatever the person does, so every round
 * takes as long. The first tap of a quick reply, or the first message typed, answers it.
 */

/** Thrown for a quick reply that can't answer: no window open, or it's answered already. */
export class NotAnswerable extends Error {
  constructor() {
    super("There's no question open for this to answer.");
  }
}

/** Shows a seat its view again, as its quick replies have changed. */
async function showAgain(tx: Transaction, worldId: string, seatId: string): Promise<void> {
  await tx
    .update(seats)
    .set({ flowVersion: sql`${seats.flowVersion} + 1` })
    .where(eq(seats.id, seatId));
  await announce(tx, { kind: "flow", worldId, seatId });
}

/** Opens a round's window, as the line that asks is posted. A round opens one at most. */
export async function openWindow(
  tx: Transaction,
  input: {
    worldId: string;
    /** The person's seat, which is asked. */
    seatId: string;
    stageKey: string;
    line: number;
    askedBy: string;
    openedAt: Date;
    closesAt: Date;
  },
): Promise<void> {
  const [opened] = await tx
    .insert(windows)
    .values(input)
    .onConflictDoNothing({ target: [windows.worldId, windows.stageKey] })
    .returning({ id: windows.id });
  if (!opened) return;
  await recordEvent(tx, {
    type: "window.opened",
    worldId: input.worldId,
    seatId: input.seatId,
    payload: {
      stage: input.stageKey,
      windowId: opened.id,
      closesAt: input.closesAt.toISOString(),
    },
  });
  await showAgain(tx, input.worldId, input.seatId);
}

/**
 * Answers the seat's window with a message it just sent, if the round has one open and not yet
 * answered when the message was sent. With `quick`, the message is that quick reply's.
 * Returns whether it answered.
 */
export async function answerWindow(
  tx: Transaction,
  input: {
    worldId: string;
    seatId: string;
    stageKey: string;
    messageId: string;
    sentAt: Date;
    quick?: string | undefined;
  },
): Promise<boolean> {
  const how = input.quick === undefined ? "typed" : "quick";
  const [answered] = await tx
    .update(windows)
    .set({
      answeredAt: input.sentAt,
      how,
      quickKey: input.quick ?? null,
      messageId: input.messageId,
    })
    .where(
      and(
        eq(windows.worldId, input.worldId),
        eq(windows.stageKey, input.stageKey),
        eq(windows.seatId, input.seatId),
        isNull(windows.answeredAt),
        isNull(windows.closedAt),
        sql`${windows.openedAt} <= ${input.sentAt.toISOString()}`,
        sql`${windows.closesAt} > ${input.sentAt.toISOString()}`,
      ),
    )
    .returning({ id: windows.id });
  if (!answered) return false;
  await recordEvent(tx, {
    type: "window.answered",
    worldId: input.worldId,
    seatId: input.seatId,
    payload: {
      stage: input.stageKey,
      windowId: answered.id,
      how,
      messageId: input.messageId,
      key: input.quick ?? null,
    },
  });
  await showAgain(tx, input.worldId, input.seatId);
  return true;
}

interface Closing extends Record<string, unknown> {
  id: string;
  world_id: string;
  seat_id: string;
  stage_key: string;
  outcome: "answered" | "missed";
}

/** Closes every window whose time is up. Any copy can; each window is closed once. */
export async function closeWindows(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    const closed = await tx.execute<Closing>(sql`
      update windows set closed_at = clock_timestamp(),
        outcome = case when answered_at is null then 'missed' else 'answered' end
      where id in (
        select id from windows
        where closed_at is null and closes_at <= clock_timestamp()
        order by closes_at
        limit 50
        for update skip locked
      )
      returning id, world_id, seat_id, stage_key, outcome`);
    if (closed.length === 0) return;
    await recordEvents(
      tx,
      closed.map((window) => ({
        type: "window.closed" as const,
        worldId: window.world_id,
        seatId: window.seat_id,
        payload: { stage: window.stage_key, windowId: window.id, outcome: window.outcome },
      })),
    );
    for (const window of closed) await showAgain(tx, window.world_id, window.seat_id);
  });
}

/** The script line whose window waits for this seat's answer on a stage now, if one does. */
export async function waitingLine(
  db: Database,
  worldId: string,
  seatId: string,
  stageKey: string,
): Promise<number | null> {
  const [waiting] = await db
    .select({ line: windows.line })
    .from(windows)
    .where(
      and(
        eq(windows.worldId, worldId),
        eq(windows.stageKey, stageKey),
        eq(windows.seatId, seatId),
        isNull(windows.answeredAt),
        isNull(windows.closedAt),
        sql`${windows.closesAt} > clock_timestamp()`,
      ),
    );
  return waiting?.line ?? null;
}
