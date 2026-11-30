import { randomUUID } from "node:crypto";
import { type Database, participants, recordEvent, type Transaction } from "@eutropia/db";
import { callModel, type Providers, type Turn } from "@eutropia/models";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { announce } from "../hub.ts";
import { addJob, type Job } from "../jobs.ts";
import { acceptMessage, Closed } from "../messages/accept.ts";
import type { Released } from "../messages/release.ts";
import { placeOf } from "../place.ts";

/** How an AI paces itself, so it reads and types about as a person would. */
export interface AgentTiming {
  /** How long after a message arrives it starts to answer. */
  replyAfterMs: number;
  /** How long it shows as typing, for each character it sends, within the two limits. */
  msPerChar: number;
  minTypingMs: number;
  maxTypingMs: number;
}

export const AGENT_TIMING: AgentTiming = {
  replyAfterMs: 1500,
  msPerChar: 60,
  minTypingMs: 1200,
  maxTypingMs: 7000,
};

/** The longest an AI's model call may take. A reply later than this would read as nobody there. */
const AGENT_BUDGET_MS = 30_000;
/** How much of the conversation the AI is given. */
const RECENT = 40;
/** The longest message an AI sends. */
const MAX_REPLY = 1000;

const HOW_TO_WRITE =
  "You're in a text chat. Write only your next message, the way you'd type it: one or two short sentences, with no quotation marks around it.";

/**
 * Called with the deliveries just released, inside the same transaction: a message from someone
 * else that reaches an AI's seat asks it for a reply, after a moment. A newer message replaces a
 * reply not yet started.
 */
export async function askForReplies(
  tx: Transaction,
  released: Released[],
  timing: AgentTiming,
): Promise<void> {
  if (released.length === 0) return;
  const ids = sql.join(
    released.map((delivery) => sql`${delivery.deliveryId}::uuid`),
    sql`, `,
  );
  const toAi = await tx.execute<{ delivery_id: string; seat_id: string }>(sql`
    select distinct on (d.to_seat_id) d.id as delivery_id, d.to_seat_id as seat_id
    from deliveries d
    join messages m on m.id = d.message_id
    join participants p on p.seat_id = d.to_seat_id and p.agent is not null
    where d.id in (${ids}) and m.from_seat_id <> d.to_seat_id
      -- An AI answers people, never another AI, or two would talk to each other without end.
      and not exists (
        select 1 from participants sp where sp.seat_id = m.from_seat_id and sp.agent is not null
      )
    order by d.to_seat_id, d.seq desc`);
  for (const delivery of toAi) {
    await addJob(tx, {
      kind: "agent-reply",
      seatId: delivery.seat_id,
      deliveryId: delivery.delivery_id,
      afterMs: timing.replyAfterMs,
    });
  }
}

/** The conversation as the AI's seat has seen it: its own messages as its turns. */
async function conversationOf(
  db: Database,
  seatId: string,
  channelId: string,
): Promise<{ turns: Turn[]; upTo: number }> {
  const rows = await db.execute<{ text: string; mine: boolean; seq: string }>(sql`
    select d.text, (m.from_seat_id = ${seatId}) as mine, d.seq from deliveries d
    join messages m on m.id = d.message_id
    where d.to_seat_id = ${seatId} and m.channel_id = ${channelId} and d.released_at is not null
    order by d.seq desc
    limit ${RECENT}`);
  const turns: Turn[] = [];
  for (const row of rows.toReversed()) {
    const role = row.mine ? "assistant" : "user";
    const last = turns.at(-1);
    // Two messages in a row from one side are one turn.
    if (last?.role === role) last.text = `${last.text}\n${row.text}`;
    else turns.push({ role, text: row.text });
  }
  // A conversation starts with the other person, and the AI answers only when they spoke last.
  while (turns[0]?.role === "assistant") turns.shift();
  return { turns, upTo: Number(rows[0]?.seq ?? 0) };
}

/**
 * Whether anything has reached the AI's seat since its reply was begun. If so, the reply is
 * dropped: a newer job, for the newer message, answers everything at once.
 */
async function overtaken(db: Database, seatId: string, upTo: number): Promise<boolean> {
  const [newer] = await db.execute<{ id: string }>(sql`
    select d.id from deliveries d join messages m on m.id = d.message_id
    where d.to_seat_id = ${seatId} and m.from_seat_id <> ${seatId}
      and d.released_at is not null and d.seq > ${upTo}
    limit 1`);
  return newer !== undefined;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * An AI's reply: asks its model, shows it typing for about as long as a person would take, and
 * sends what it wrote through the same path as anyone's message. If the model fails, it says
 * nothing this time; the next message gives it another chance.
 */
export async function replyAsAgent(
  db: Database,
  providers: Providers,
  job: Job,
  timing: AgentTiming,
  sent: (dueAt: Date[]) => void,
): Promise<void> {
  const [ai] = await db
    .select({ id: participants.id, agent: participants.agent, ending: participants.ending })
    .from(participants)
    .where(and(eq(participants.seatId, job.seatId), isNotNull(participants.agent)));
  if (!ai?.agent || ai.ending) return;
  const place = await placeOf(db, job.seatId);
  const agent = place.study.agents[ai.agent];
  const spec = agent ? place.study.models[agent.model] : undefined;
  if (!agent || !spec) return;

  // Only in a chat that's running for this seat.
  const [open] = await db.execute<{ stage_key: string }>(sql`
    select s.stage_key from seats s
    join activity_runs r on r.world_id = s.world_id and r.stage_key = s.stage_key
    where s.id = ${job.seatId} and r.ended_at is null
      and (r.ends_at is null or r.ends_at > clock_timestamp())`);
  const stage = place.study.flow.find((candidate) => candidate.key === open?.stage_key);
  if (stage?.step !== "activity") return;
  const channelId = place.channels.get(stage.channel);
  if (!channelId) return;

  const { turns, upTo } = await conversationOf(db, job.seatId, channelId);
  if (turns.at(-1)?.role !== "user") return;

  const [world] = await db.execute<{ study_id: string; launch_id: string | null }>(sql`
    select v.study_id, w.launch_id from worlds w
    join study_versions v on v.id = w.study_version_id where w.id = ${place.worldId}`);
  const result = await callModel(db, providers, {
    purpose: "agent",
    studyId: world?.study_id ?? "",
    launchId: world?.launch_id ?? null,
    worldId: place.worldId,
    seatId: job.seatId,
    limitUsd: place.study.spending?.limitUsd ?? 0,
    spec,
    system: `${agent.persona}\n\n${HOW_TO_WRITE}`,
    messages: turns,
    budgetMs: AGENT_BUDGET_MS,
  });
  if (result.status !== "ok") return;
  const text = result.text
    .trim()
    .replace(/^"(.*)"$/s, "$1")
    .slice(0, MAX_REPLY)
    .trim();
  if (!text) return;
  // Something newer came while it thought: that one's job answers it all.
  if (await overtaken(db, job.seatId, upTo)) return;

  const typing = (on: boolean) =>
    Promise.all([
      recordEvent(db, {
        type: on ? "typing.started" : "typing.stopped",
        worldId: place.worldId,
        seatId: job.seatId,
        payload: { channelId },
      }),
      announce(db, {
        kind: "typing",
        worldId: place.worldId,
        seat: place.key,
        channel: stage.channel,
        on,
      }),
    ]);
  await typing(true);
  await pause(
    Math.min(timing.maxTypingMs, Math.max(timing.minTypingMs, text.length * timing.msPerChar)),
  );
  await typing(false);
  // And while it typed.
  if (await overtaken(db, job.seatId, upTo)) return;

  try {
    const accepted = await acceptMessage(db, {
      seatId: job.seatId,
      channelKey: stage.channel,
      clientId: randomUUID(),
      text,
    });
    await recordEvent(db, {
      type: "agent.replied",
      worldId: place.worldId,
      seatId: job.seatId,
      participantId: ai.id,
      payload: { participantId: ai.id, callId: result.callId },
    });
    sent(accepted.dueAt);
  } catch (error) {
    // The chat ended while it typed. Nothing is owed.
    if (!(error instanceof Closed)) throw error;
  }
}
