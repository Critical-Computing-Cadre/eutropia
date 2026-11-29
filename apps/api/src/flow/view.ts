import type { Flow, FlowView, Stage } from "@eutropia/core";
import { type Database, seats } from "@eutropia/db";
import { eq, sql } from "drizzle-orm";
import { type Place, placeOf } from "../place.ts";

/** What a seat on this stage should be shown. */
export function viewOf(place: Place, stage: Stage): FlowView {
  const { flow } = place.study;
  const at = { key: stage.key, step: flow.indexOf(stage) + 1, of: flow.length };
  switch (stage.step) {
    case "page":
      return { ...at, kind: "page", blocks: stage.blocks, button: stage.button };
    case "questions":
      return { ...at, kind: "questions", title: stage.title, questions: stage.questions };
    case "activity":
      return { ...at, kind: "activity", channel: stage.channel, endsAt: null };
    case "link":
      return {
        ...at,
        kind: "link",
        blocks: stage.blocks,
        button: stage.button,
        // The ids let the survey's answers be joined to this study's data.
        url: stage.url.replaceAll("{seat}", place.seatId).replaceAll("{world}", place.worldId),
      };
    case "end":
      return { ...at, kind: "end", blocks: stage.blocks };
  }
}

/** A seat's place in the flow, with the database's time when it was read. */
export async function flowView(db: Database, seatId: string): Promise<Flow> {
  const place = await placeOf(db, seatId);
  const [seat] = await db
    .select({
      stageKey: seats.stageKey,
      version: seats.flowVersion,
      now: sql<string>`to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
    })
    .from(seats)
    .where(eq(seats.id, seatId));
  const stage = place.study.flow.find((candidate) => candidate.key === seat?.stageKey);
  if (!seat || !stage) throw new Error(`The seat ${seatId} isn't on a stage of its study.`);
  return { version: seat.version, now: seat.now, view: viewOf(place, stage) };
}
