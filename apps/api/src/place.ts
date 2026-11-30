import type { StudyDefinition } from "@eutropia/core";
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
