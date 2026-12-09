import type { Cell, Stage, StudyDefinition } from "@eutropia/core";
import {
  channels,
  type Database,
  readDefinition,
  seats,
  type Transaction,
  worlds,
} from "@eutropia/db";
import { resolveFeatures, type SeatFeatures } from "@eutropia/features";
import { eq } from "drizzle-orm";

/** One seat of a world, with what its study says about it. */
export interface PlaceSeat {
  id: string;
  key: string;
  /** What other seats are shown for this one. Null means "Your partner". */
  name: string | null;
  features: SeatFeatures;
}

/** What a seat's world looks like: the parts that never change while the world runs. */
export interface Place {
  seatId: string;
  key: string;
  worldId: string;
  study: StudyDefinition;
  /** The frozen version the world runs, which its images are stored with. */
  versionId: string;
  /** The world's cell, written when the world is made. */
  cell: Cell;
  /** This seat's features outside rounds. A round can change them: see `featuresAt`. */
  features: SeatFeatures;
  /** Channel ids by key. */
  channels: Map<string, string>;
  /** Every seat in the world, this one included. */
  seats: PlaceSeat[];
}

/**
 * Remembered per seat, because it's read for every message and doesn't change: a world runs one
 * frozen version of its study, and its seats and channels are made with it. When seats can join a
 * world later, this has to forget that world. Where a seat is in the flow does change, and is
 * never kept here.
 */
const places = new Map<string, Place>();

export async function placeOf(db: Database | Transaction, seatId: string): Promise<Place> {
  const known = places.get(seatId);
  if (known) return known;

  const [seat] = await db
    .select({
      key: seats.key,
      worldId: seats.worldId,
      versionId: worlds.studyVersionId,
      cellKey: worlds.cellKey,
      cell: worlds.cell,
    })
    .from(seats)
    .innerJoin(worlds, eq(worlds.id, seats.worldId))
    .where(eq(seats.id, seatId));
  if (!seat) throw new Error(`There's no seat ${seatId}.`);

  const study = await readDefinition(db, seat.versionId);
  // The world's cell is written when the world is made and never changes, so it's safe to keep.
  const cell = { key: seat.cellKey, levels: seat.cell };
  const inWorld = await db.select().from(channels).where(eq(channels.worldId, seat.worldId));
  const everyone = await db
    .select({ id: seats.id, key: seats.key })
    .from(seats)
    .where(eq(seats.worldId, seat.worldId));
  const place: Place = {
    seatId,
    key: seat.key,
    worldId: seat.worldId,
    study,
    versionId: seat.versionId,
    cell,
    features: resolveFeatures(study, seat.key, cell),
    channels: new Map(inWorld.map((channel) => [channel.key, channel.id])),
    seats: everyone.map((other) => ({
      ...other,
      name: study.seats.find((candidate) => candidate.key === other.key)?.name ?? null,
      features: resolveFeatures(study, other.key, cell),
    })),
  };
  places.set(seatId, place);
  return place;
}

/** Each place's features by seat and round, worked out once each. */
const inRounds = new WeakMap<Place, Map<string, SeatFeatures>>();

/**
 * What a seat of this world can see and do on a stage. In a round that's what the world's cell
 * gives that round, which can differ from round to round. Anywhere else it's the seat's own.
 */
export function featuresAt(place: Place, seatKey: string, stage: Stage | undefined): SeatFeatures {
  const round = stage?.step === "activity" ? stage.round?.number : undefined;
  if (round === undefined) {
    if (seatKey === place.key) return place.features;
    const seat = place.seats.find((candidate) => candidate.key === seatKey);
    if (!seat) throw new Error(`The world ${place.worldId} has no seat ${seatKey}.`);
    return seat.features;
  }
  let known = inRounds.get(place);
  if (!known) {
    known = new Map();
    inRounds.set(place, known);
  }
  const key = `${seatKey}:${round}`;
  let features = known.get(key);
  if (!features) {
    features = resolveFeatures(place.study, seatKey, place.cell, round);
    known.set(key, features);
  }
  return features;
}
