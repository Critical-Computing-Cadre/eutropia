import {
  type Group,
  mediaPath,
  type Script,
  type Stage,
  scriptFor,
  scriptLineTimes,
  windowLine,
} from "@eutropia/core";
import { type Database, recordEvent, scriptLines, seats, type Transaction } from "@eutropia/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { AGENT_TIMING } from "./agents/partner.ts";
import { type Activity, startRun } from "./flow/activity.ts";
import { inWorld } from "./flow/advance.ts";
import { announce } from "./hub.ts";
import { type AcceptedWithDue, acceptMessage, Closed } from "./messages/accept.ts";
import { type Place, placeOf } from "./place.ts";
import { addReaction } from "./reactions.ts";
import { NotAnswerable } from "./windows.ts";

/**
 * Scripted members (step 7a): a round with a script waits on the chat list until its person opens
 * the group. That starts the round, and writes each of its lines down with its time. Every beat,
 * any copy of the server takes the lines that are due, shows their member typing, and posts them.
 */

/** How long a member shows as typing before a line, as an AI would for the same words. */
export function typingMs(text: string): number {
  const { msPerChar, minTypingMs, maxTypingMs } = AGENT_TIMING;
  return Math.min(maxTypingMs, Math.max(minTypingMs, text.length * msPerChar));
}

/** The script of the round a seat is on, if it has one. */
export function scriptAt(place: Place, stage: Stage | null | undefined): Script | null {
  if (stage?.step !== "activity") return null;
  return scriptFor(place.study, place.cell, stage);
}

export const imageUrl = (place: Place, key: string | undefined) =>
  key && place.study.media?.[key] ? mediaPath(place.versionId, key) : null;

/**
 * Whether a line's round is still running, as `acceptMessage` asks of a worded line: not ended,
 * and its time not up.
 */
async function stillRunning(
  db: Database,
  row: { world_id: string; stage_key: string },
): Promise<boolean> {
  const [open] = await db.execute<{ id: string }>(sql`
    select id from activity_runs
    where world_id = ${row.world_id} and stage_key = ${row.stage_key} and ended_at is null
      and (ends_at is null or ends_at > clock_timestamp())`);
  return open !== undefined;
}

/**
 * What tapping a card does in a round: in the Messenger look, opens its article (which comes
 * with the card), unless the study says links don't open. Anywhere else, nothing opens.
 */
export function linksOf(place: Place): "article" | "notice" {
  const { platform } = place.study;
  return platform.template === "messenger" ? (platform.links ?? "article") : "notice";
}

/** The round's group as the app shows it: names and pictures, never the script's keys. */
export function groupOf(place: Place, script: Script): Group {
  return {
    name: script.group.name,
    avatarUrl: imageUrl(place, script.group.avatar),
    cast: Object.fromEntries(
      Object.entries(script.cast).map(([seat, member]) => [
        seat,
        { name: member.name, avatarUrl: imageUrl(place, member.avatar) },
      ]),
    ),
    before: script.before.map((said) =>
      "date" in said
        ? { kind: "date" as const, text: said.date }
        : { kind: "system" as const, text: said.system },
    ),
  };
}

/** The line the chat list shows for the group: the script's own, or its first line's words. */
export function previewOf(script: Script): string {
  if (script.preview !== undefined) return script.preview;
  const [first] = script.lines;
  const name = first ? script.cast[first.seat]?.name : undefined;
  return first && name ? `${name}: ${first.text}` : "";
}

/**
 * Someone opened a round's group: the round starts now, and its lines are written down with their
 * times from this moment. Opened again, from another window or after a lost connection, it
 * changes nothing. Refuses nothing: a stale open for a stage the seat has left is dropped.
 */
export async function openChat(
  db: Database,
  seatId: string,
  stageKey: string,
  who?: string,
): Promise<void> {
  await inWorld(
    db,
    seatId,
    async (tx, place, stage) => {
      if (stage?.key !== stageKey || stage.step !== "activity") return;
      const script = scriptAt(place, stage);
      if (!script) return;
      const [run] = await tx.execute<{ id: string }>(sql`
        select id from activity_runs where world_id = ${place.worldId} and stage_key = ${stage.key}`);
      if (run) return;
      await recordEvent(tx, {
        type: "chat.opened",
        worldId: place.worldId,
        seatId,
        ...(who ? { participantId: who } : {}),
        payload: { stage: stage.key },
      });
      const startedAt = await startRun(tx, place, stage);
      await writeLines(tx, place, stage, script, startedAt);
    },
    who,
  );
}

/** Writes a round's lines down for its world, each with when it's typed and when it's posted. */
async function writeLines(
  tx: Transaction,
  place: Place,
  stage: Activity,
  script: Script,
  startedAt: Date,
): Promise<void> {
  const times = scriptLineTimes(script);
  const start = startedAt.getTime();
  const rows = script.lines.map((line, at) => {
    const seat = place.seats.find((candidate) => candidate.key === line.seat);
    if (!seat) throw new Error(`The world ${place.worldId} has no seat ${line.seat}.`);
    const due = start + (times[at] ?? 0) * 1000;
    // Typing starts no earlier than the round: a line at its very start just arrives. A
    // reaction isn't typed.
    const typing = line.react ? due : Math.max(start, due - typingMs(line.text));
    return {
      worldId: place.worldId,
      stageKey: stage.key,
      line: at,
      seatId: seat.id,
      typingAt: new Date(typing),
      dueAt: new Date(due),
    };
  });
  if (rows.length > 0) await tx.insert(scriptLines).values(rows).onConflictDoNothing();
}

/** How long a taken line may go unfinished before another copy takes it, as its copy has died. */
const ABANDONED_AFTER = "15 seconds";

interface Due extends Record<string, unknown> {
  id: string;
  world_id: string;
  stage_key: string;
  line: number;
  seat_id: string;
  due_at: string;
}

async function typing(db: Database, line: Due, channel: string, on: boolean): Promise<void> {
  const place = await placeOf(db, line.seat_id);
  const channelId = place.channels.get(channel);
  await recordEvent(db, {
    type: on ? "typing.started" : "typing.stopped",
    worldId: line.world_id,
    seatId: line.seat_id,
    payload: { channelId: channelId ?? "" },
  });
  await announce(db, { kind: "typing", worldId: line.world_id, seat: place.key, channel, on });
}

/**
 * The message a member's reaction or quote points at: an earlier line's, once posted, or the
 * person's answer to the round's window. Null if there's none.
 */
async function reactionTarget(
  db: Database,
  row: Due,
  to: number | "answer",
): Promise<string | null> {
  const [found] =
    to === "answer"
      ? await db.execute<{ message_id: string | null }>(sql`
          select message_id from windows
          where world_id = ${row.world_id} and stage_key = ${row.stage_key}
          order by opened_at desc limit 1`)
      : await db.execute<{ message_id: string | null }>(sql`
          select message_id from script_lines
          where world_id = ${row.world_id} and stage_key = ${row.stage_key} and line = ${to}`);
  return found?.message_id ?? null;
}

/** The script line a row stands for, and its round's channel, or null if the study has neither. */
async function lineOf(db: Database, row: Due) {
  const place = await placeOf(db, row.seat_id);
  const stage = place.study.flow.find((candidate) => candidate.key === row.stage_key);
  const script = scriptAt(place, stage);
  const line = script?.lines[row.line];
  if (!line || stage?.step !== "activity") return null;
  return { line, channel: stage.channel, person: personSeat(place) };
}

/** The world's one seat for a person: the one a scripted study's questions are asked of. */
function personSeat(place: Place): string | null {
  const key = place.study.seats.find((seat) => !seat.scripted && seat.agent === undefined)?.key;
  return place.seats.find((seat) => seat.key === key)?.id ?? null;
}

/**
 * One beat of every world's scripts: shows typing for lines about to come, then posts the lines
 * that are due, through the path every message takes, outside the delay rule. A line is taken by
 * one copy at a time; its message's client id is its row's id, so even one taken again after a
 * copy died is posted once. A line whose round has ended is closed, and never posted.
 */
export async function playLines(
  db: Database,
  copyId: string,
  sent: (dueAt: Date[]) => void,
): Promise<void> {
  const typingNow = await db.execute<Due>(sql`
    update script_lines set typed_at = clock_timestamp()
    where id in (
      select id from script_lines
      where done_at is null and typed_at is null and typing_at < due_at
        and typing_at <= clock_timestamp()
      order by typing_at
      limit 50
      for update skip locked
    )
    returning id, world_id, stage_key, line, seat_id, due_at`);
  for (const row of typingNow) {
    const found = await lineOf(db, row);
    if (found) await typing(db, row, found.channel, true);
  }

  // Until no line is ready: each pass takes at most one line a round.
  while ((await postReady(db, copyId, sent)) > 0) {}
}

/**
 * Takes and posts the lines that are due and ready, and says how many it took. A line is ready
 * once every line before it in its round is done, so lines come in the script's order even when
 * two copies post them: a reply or a reaction always finds the line it's to.
 */
async function postReady(
  db: Database,
  copyId: string,
  sent: (dueAt: Date[]) => void,
): Promise<number> {
  const due = await db.execute<Due>(sql`
    update script_lines set taken_at = clock_timestamp(), taken_by = ${copyId}
    where id in (
      select id from script_lines l
      where done_at is null and due_at <= clock_timestamp()
        and (taken_at is null or taken_at < clock_timestamp() - ${ABANDONED_AFTER}::interval)
        and not exists (
          select 1 from script_lines before
          where before.world_id = l.world_id and before.stage_key = l.stage_key
            and before.line < l.line and before.done_at is null)
      order by due_at, line
      limit 50
      for update skip locked
    )
    returning id, world_id, stage_key, line, seat_id, due_at`);
  // In order: lines of different rounds can be taken together.
  for (const row of due.toSorted((a, b) => a.line - b.line)) {
    const found = await lineOf(db, row);
    let outcome: "sent" | "closed" | "reacted" | "skipped" = "closed";
    let messageId: string | null = null;
    if (found?.line.react && !(await stillRunning(db, row))) {
      // Its round is over, as a worded line's would be refused: closed, and never kept.
      outcome = "closed";
    } else if (found?.line.react) {
      // A reaction lands on its line's message, or on the person's answer to the window. With
      // nothing there, it's skipped, and the skip recorded.
      const { to, with: emoji } = found.line.react;
      const target = await reactionTarget(db, row, to);
      if (target) {
        await addReaction(db, row.world_id, row.seat_id, target, emoji);
        outcome = "reacted";
      } else {
        outcome = "skipped";
        await recordEvent(db, {
          type: "script.skipped",
          worldId: row.world_id,
          seatId: row.seat_id,
          payload: { stage: row.stage_key, line: row.line },
        });
      }
    } else if (found) {
      const { line, channel, person } = found;
      // A question's window is as long as the script says from when the line was due, so the
      // lines after it, timed from the same point, always come once it has closed.
      const opens =
        line.window && person
          ? {
              seatId: person,
              line: row.line,
              closesAt: new Date(new Date(row.due_at).getTime() + line.window.seconds * 1000),
            }
          : undefined;
      try {
        const accepted = await acceptMessage(db, {
          seatId: row.seat_id,
          channelKey: channel,
          clientId: `script:${row.id}`,
          stage: row.stage_key,
          text: line.text,
          kind: line.kind,
          content:
            line.kind === "text" && !line.marks
              ? null
              : {
                  ...(line.image ? { image: line.image } : {}),
                  ...(line.card ? { card: line.card } : {}),
                  ...(line.marks ? { marks: line.marks } : {}),
                },
          scripted: true,
          opens,
          replyTo:
            line.reply === undefined
              ? undefined
              : ((await reactionTarget(db, row, line.reply)) ?? undefined),
        });
        outcome = "sent";
        messageId = accepted.messageId;
        sent(accepted.dueAt);
      } catch (error) {
        if (!(error instanceof Closed)) throw error;
      }
      await typing(db, row, channel, false);
    }
    await db
      .update(scriptLines)
      .set({ doneAt: sql`clock_timestamp()`, outcome, messageId })
      .where(and(eq(scriptLines.id, row.id), isNull(scriptLines.doneAt)));
  }
  return due.length;
}

/**
 * The person tapped a quick reply: the server posts its words, from the round's script, as their
 * answer. Throws `NotAnswerable` for a key the question doesn't have, or a window that isn't
 * waiting for an answer, and `Closed` once the round has ended.
 */
export async function quickReply(
  db: Database,
  seatId: string,
  stageKey: string,
  key: string,
): Promise<AcceptedWithDue> {
  const place = await placeOf(db, seatId);
  const stage = place.study.flow.find((candidate) => candidate.key === stageKey);
  const script = scriptAt(place, stage);
  const reply = (script && windowLine(script))?.window?.quick.find((quick) => quick.key === key);
  if (!reply || stage?.step !== "activity") throw new NotAnswerable();
  return acceptMessage(db, {
    seatId,
    channelKey: stage.channel,
    // One a round: a second tap is the same message, and refused.
    clientId: `quick:${stage.key}`,
    stage: stage.key,
    text: reply.text,
    quick: key,
  });
}

/**
 * Records a tap on one of the study's made-up chats, or on a group's call button. Neither opens
 * anything, and neither has words in it. A chat the study doesn't have is left out, and so is a
 * tap from a stage the seat isn't on: the stage is the app's word, so it's checked.
 */
export async function noteTap(
  db: Database,
  seatId: string,
  tapped: { stage: string } & ({ chat: string } | { video: boolean }),
): Promise<void> {
  const place = await placeOf(db, seatId);
  const [seat] = await db.select({ stage: seats.stageKey }).from(seats).where(eq(seats.id, seatId));
  if (seat?.stage !== tapped.stage) return;
  if ("chat" in tapped) {
    if (!(place.study.chats ?? []).some((chat) => chat.key === tapped.chat)) return;
    await recordEvent(db, {
      type: "chat.tapped",
      worldId: place.worldId,
      seatId,
      payload: { stage: tapped.stage, chat: tapped.chat },
    });
    return;
  }
  await recordEvent(db, {
    type: "call.tapped",
    worldId: place.worldId,
    seatId,
    payload: { stage: tapped.stage, kind: tapped.video ? "video" : "voice" },
  });
}
