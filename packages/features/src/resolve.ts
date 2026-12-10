import { type Cell, FEATURE_KEYS, type FeatureKey, type StudyDefinition } from "@eutropia/core";
import { messenger } from "./templates/messenger.ts";
import { plain } from "./templates/plain.ts";

/**
 * What one seat can see or do. A feature is about the seat it's set for: the typing indicator off
 * for a seat means that seat isn't shown who's typing, not that its own typing is hidden.
 */
export type SeatFeatures = Record<FeatureKey, boolean>;

const templates = { plain, messenger };

/**
 * Works out a seat's features. Each of these overrides the one before: the template, the study,
 * the levels of the world's cell (in the order the study lists its factors), the seat, what those
 * levels say about that seat, and then, in a round, what the levels say about that round for
 * everyone and for that seat.
 */
export function resolveFeatures(
  study: StudyDefinition,
  seatKey: string,
  cell?: Cell,
  round?: number,
): SeatFeatures {
  const seat = study.seats.find((candidate) => candidate.key === seatKey);
  if (!seat) throw new Error(`The study ${study.name} has no seat called ${seatKey}.`);

  const levels = (study.design?.factors ?? []).flatMap((factor) => {
    const chosen = cell?.levels[factor.key];
    if (chosen === undefined) return [];
    const level = factor.levels.find((candidate) => candidate.key === chosen);
    if (!level) {
      throw new Error(`The study ${study.name} has no level ${chosen} of ${factor.key}.`);
    }
    return [level];
  });

  const inRound = round === undefined ? [] : levels.map((level) => level.rounds[String(round)]);

  const resolved = { ...templates[study.platform.template] };
  const layers = [
    study.platform.features,
    ...levels.map((level) => level.features),
    seat.features,
    ...levels.map((level) => level.seats[seatKey]?.features ?? {}),
    ...inRound.map((given) => given?.features ?? {}),
    ...inRound.map((given) => given?.seats[seatKey]?.features ?? {}),
  ];
  for (const layer of layers) {
    for (const key of FEATURE_KEYS) {
      const value = layer[key];
      if (value !== undefined) resolved[key] = value;
    }
  }
  return resolved;
}
