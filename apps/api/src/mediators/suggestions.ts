import {
  mediatorRuns,
  type StudyDefinition,
  type SuggestionsMediator,
  stateFor,
} from "@eutropia/core";
import { type Database, recordEvent, suggestions, type Transaction } from "@eutropia/db";
import { callModel, type Providers } from "@eutropia/models";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { announce } from "../hub.ts";
import { addJob, type Job } from "../jobs.ts";
import type { Released } from "../messages/release.ts";
import { featuresAt, type Place, placeOf } from "../place.ts";
import { describeError } from "../report.ts";

/** How much of the conversation the model is shown. */
const RECENT = 30;

/** The study's suggestion mediator for a channel, if it has one. */
function mediatorFor(study: StudyDefinition, channelKey: string): SuggestionsMediator | null {
  return (
    study.mediators.find(
      (mediator): mediator is SuggestionsMediator =>
        mediator.kind === "suggested-replies" && mediator.channel === channelKey,
    ) ?? null
  );
}

/**
 * The suggestion mediator that runs for this seat on a message sent on this stage, if one does.
 * The seat needs suggestions on in that round, and on a channel with states, the round's state
 * has to list the mediator.
 */
function mediatorRunning(
  place: Place,
  channelKey: string,
  stageKey: string | null,
): SuggestionsMediator | null {
  const mediator = mediatorFor(place.study, channelKey);
  if (!mediator) return null;
  const stage = place.study.flow.find((candidate) => candidate.key === stageKey);
  if (!featuresAt(place, place.key, stage).suggestions) return null;
  const state = stage?.step === "activity" ? stateFor(place.study, place.cell, stage) : null;
  return mediatorRuns(place.study, mediator.key, channelKey, state) ? mediator : null;
}

/**
 * Called with the deliveries just released, inside the same transaction: a delivery from
 * someone else, to a seat that has suggestions on that channel, asks for a set.
 */
export async function askForSuggestions(tx: Transaction, released: Released[]): Promise<void> {
  if (released.length === 0) return;
  const ids = sql.join(
    released.map((delivery) => sql`${delivery.deliveryId}::uuid`),
    sql`, `,
  );
  const fromOthers = await tx.execute<{
    delivery_id: string;
    seat_id: string;
    channel: string;
    stage_key: string | null;
  }>(sql`
    select d.id as delivery_id, d.to_seat_id as seat_id, c.key as channel, m.stage_key
    from deliveries d
    join messages m on m.id = d.message_id
    join channels c on c.id = m.channel_id
    where d.id in (${ids}) and m.from_seat_id <> d.to_seat_id
      -- Nobody reads suggestions for an AI's seat, or a scripted one.
      and not exists (
        select 1 from participants p where p.seat_id = d.to_seat_id
          and (p.agent is not null or p.scripted)
      )`);
  for (const delivery of fromOthers) {
    const place = await placeOf(tx, delivery.seat_id);
    // Working it out reads only the study, with no query, so a mistake in that data costs this
    // seat its suggestions and nothing else. Thrown, it would undo the release it's part of.
    let running: SuggestionsMediator | null;
    try {
      running = mediatorRunning(place, delivery.channel, delivery.stage_key);
    } catch (error) {
      console.error(`Skipped suggestions for a seat: ${describeError(error)}`);
      continue;
    }
    if (!running) continue;
    await addJob(tx, {
      kind: "suggest",
      seatId: delivery.seat_id,
      deliveryId: delivery.delivery_id,
    });
  }
}

const SYSTEM = [
  "You suggest replies for a person in a text chat.",
  "Write each reply in that person's voice, the way they might type it: short, plain, and under fifteen words.",
  "Make the replies different from each other.",
  "Never mention being an AI or that these are suggestions.",
].join(" ");

/** The conversation as this seat has seen it, oldest first. */
async function conversationOf(db: Database, seatId: string, channelId: string) {
  const rows = await db.execute<{ text: string; mine: boolean }>(sql`
    select d.text, (m.from_seat_id = ${seatId}) as mine from deliveries d
    join messages m on m.id = d.message_id
    where d.to_seat_id = ${seatId} and m.channel_id = ${channelId} and d.released_at is not null
    order by d.seq desc
    limit ${RECENT}`);
  return rows.toReversed();
}

/**
 * Makes a set of suggestions for a seat: from the model, inside its budget, or from the study's
 * list when the model is late, fails, or the study has spent its limit. Stores the set, and tells
 * the seat.
 */
export async function makeSuggestions(db: Database, providers: Providers, job: Job): Promise<void> {
  const place = await placeOf(db, job.seatId);
  const [delivery] = await db.execute<{
    channel: string;
    channel_id: string;
    stage_key: string | null;
  }>(sql`
    select c.key as channel, c.id as channel_id, m.stage_key from deliveries d
    join messages m on m.id = d.message_id join channels c on c.id = m.channel_id
    where d.id = ${job.deliveryId}`);
  if (!delivery) return;
  const mediator = mediatorRunning(place, delivery.channel, delivery.stage_key);
  if (!mediator) return;

  let items: string[] = [];
  let source: "model" | "list" = "list";
  let callId: string | null = null;
  const spec = mediator.model ? place.study.models[mediator.model] : undefined;
  if (spec) {
    const [world] = await db.execute<{ study_id: string; launch_id: string | null }>(sql`
      select v.study_id, w.launch_id from worlds w
      join study_versions v on v.id = w.study_version_id where w.id = ${place.worldId}`);
    const lines = (await conversationOf(db, job.seatId, delivery.channel_id)).map(
      (line) => `${line.mine ? "Me" : "Them"}: ${line.text}`,
    );
    const result = await callModel(db, providers, {
      purpose: "suggest",
      studyId: world?.study_id ?? "",
      launchId: world?.launch_id ?? null,
      worldId: place.worldId,
      seatId: job.seatId,
      limitUsd: place.study.spending?.limitUsd ?? 0,
      spec,
      system: SYSTEM,
      messages: [
        {
          role: "user",
          text: `The chat so far:\n${lines.join("\n")}\n\nSuggest ${mediator.count} replies I could send next.`,
        },
      ],
      schema: z.object({ replies: z.array(z.string()) }),
      budgetMs: mediator.budgetMs,
    });
    callId = result.callId;
    if (result.status === "ok") {
      const parsed = result.parsed as { replies: string[] };
      items = parsed.replies
        .map((reply) => reply.trim())
        .filter((reply) => reply.length > 0 && reply.length <= 500)
        .slice(0, mediator.count);
      if (items.length > 0) source = "model";
    }
  }
  if (items.length === 0) items = mediator.list.slice(0, mediator.count);
  if (items.length === 0) return;

  await db.transaction(async (tx) => {
    const [made] = await tx
      .insert(suggestions)
      .values({
        seatId: job.seatId,
        channelId: delivery.channel_id,
        deliveryId: job.deliveryId,
        items,
        source,
        callId,
      })
      .returning({ id: suggestions.id });
    if (!made) throw new Error("The suggestions weren't saved.");
    await recordEvent(tx, {
      type: "suggestions.offered",
      worldId: place.worldId,
      seatId: job.seatId,
      payload: { suggestionId: made.id, source, count: items.length },
    });
    await announce(tx, { kind: "suggestions", seatId: job.seatId });
  });
}

/** The newest set offered to a seat, if any. */
export async function newestSuggestions(
  db: Database,
  seatId: string,
): Promise<{ id: string; items: string[] } | null> {
  const [newest] = await db
    .select({ id: suggestions.id, items: suggestions.items })
    .from(suggestions)
    .where(eq(suggestions.seatId, seatId))
    .orderBy(desc(suggestions.at))
    .limit(1);
  return newest ?? null;
}
