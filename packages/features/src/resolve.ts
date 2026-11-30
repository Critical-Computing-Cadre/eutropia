import { type Cell, FEATURE_KEYS, type FeatureKey, type StudyDefinition } from "@eutropia/core";
import { plain } from "./templates/plain.ts";

/**
 * What one seat can see or do. A feature is about the seat it's set for: the typing indicator off
 * for a seat means that seat isn't shown who's typing, not that its own typing is hidden.
 */
export type SeatFeatures = Record<FeatureKey, boolean>;

const templates = { plain };

/**
 * Works out a seat's features. Each of these overrides the one before: the template, the study,
 * the levels of the world's cell (in the order the study lists its factors), the seat, and then
 * what those levels say about that seat. Rounds will come after.
 */
export function resolveFeatures(
  study: StudyDefinition,
  seatKey: string,
  cell?: Cell,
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

  const resolved = { ...templates[study.platform.template] };
  const layers = [
    study.platform.features,
    ...levels.map((level) => level.features),
    seat.features,
    ...levels.map((level) => level.seats[seatKey]?.features ?? {}),
  ];
  for (const layer of layers) {
    for (const key of FEATURE_KEYS) {
      const value = layer[key];
      if (value !== undefined) resolved[key] = value;
    }
  }
  return resolved;
}
