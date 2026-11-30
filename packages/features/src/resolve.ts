import { FEATURE_KEYS, type FeatureKey, type StudyDefinition } from "@eutropia/core";
import { plain } from "./templates/plain.ts";

/**
 * What one seat can see or do. A feature is about the seat it's set for: the typing indicator off
 * for a seat means that seat isn't shown who's typing, not that its own typing is hidden.
 */
export type SeatFeatures = Record<FeatureKey, boolean>;

const templates = { plain };

/**
 * Works out a seat's features. Each level overrides the one before: the template, then the study,
 * then the seat. Conditions and rounds will sit between the study and the seat.
 */
export function resolveFeatures(study: StudyDefinition, seatKey: string): SeatFeatures {
  const seat = study.seats.find((candidate) => candidate.key === seatKey);
  if (!seat) throw new Error(`The study ${study.name} has no seat called ${seatKey}.`);

  const resolved = { ...templates[study.platform.template] };
  for (const level of [study.platform.features, seat.features]) {
    for (const key of FEATURE_KEYS) {
      const value = level[key];
      if (value !== undefined) resolved[key] = value;
    }
  }
  return resolved;
}
