import { z } from "zod";

// Coordinates are fractions (0 to 1) of the map's width and height, from the top left.
export type Point = [number, number];

const coordinate = z.number().min(0).max(1);
const pointSchema = z.tuple([coordinate, coordinate]);

export const mapViewSchema = z.object({
  start: pointSchema,
  finish: pointSchema.optional(),
  route: z.array(pointSchema).optional(),
  landmarks: z.array(z.object({ name: z.string().min(1), at: pointSchema })),
});
export type MapView = z.infer<typeof mapViewSchema>;

export const mapSetSchema = z.object({
  giver: mapViewSchema,
  follower: mapViewSchema,
});
export type MapSet = z.infer<typeof mapSetSchema>;

export const MAX_POINTS_PER_LINE = 2000;

export const strokeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("line"), points: z.array(pointSchema).max(MAX_POINTS_PER_LINE) }),
  z.object({ kind: z.literal("undo") }),
  z.object({ kind: z.literal("clear") }),
]);
export type Stroke = z.infer<typeof strokeSchema>;

// How close to the finish counts as reaching it: 5% of the map's width.
export const REACH_DISTANCE = 0.05;

/** Applies undo and clear in order, then joins the lines that remain. */
export function finalPath(strokes: Stroke[]): Point[] {
  let lines: Point[][] = [];
  for (const stroke of strokes) {
    if (stroke.kind === "line") lines.push(stroke.points);
    else if (stroke.kind === "undo") lines = lines.slice(0, -1);
    else lines = [];
  }
  return lines.flat();
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** Spreads `count` points evenly along the path's length. */
export function resample(path: Point[], count = 200): Point[] {
  const first = path[0];
  if (first === undefined) return [];
  if (path.length === 1) return Array.from({ length: count }, (): Point => [first[0], first[1]]);

  // Running length at each vertex.
  const lengths = [0];
  for (let i = 1; i < path.length; i++) {
    lengths.push((lengths[i - 1] ?? 0) + distance(path[i - 1] as Point, path[i] as Point));
  }
  const total = lengths[lengths.length - 1] ?? 0;

  const out: Point[] = [];
  let segment = 1;
  for (let i = 0; i < count; i++) {
    const target = count === 1 ? 0 : (total * i) / (count - 1);
    while (segment < path.length - 1 && (lengths[segment] ?? 0) < target) segment++;
    const a = path[segment - 1] as Point;
    const b = path[segment] as Point;
    const segmentLength = (lengths[segment] ?? 0) - (lengths[segment - 1] ?? 0);
    const t = segmentLength === 0 ? 0 : (target - (lengths[segment - 1] ?? 0)) / segmentLength;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return distance(p, a);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared));
  return distance(p, [a[0] + t * dx, a[1] + t * dy]);
}

function distanceToRoute(p: Point, route: Point[]): number {
  const only = route[0];
  if (only === undefined) return Number.POSITIVE_INFINITY;
  if (route.length === 1) return distance(p, only);
  let best = Number.POSITIVE_INFINITY;
  for (let i = 1; i < route.length; i++) {
    best = Math.min(best, distanceToSegment(p, route[i - 1] as Point, route[i] as Point));
  }
  return best;
}

function meanDistanceTo(from: Point[], line: Point[]): number {
  return from.reduce((sum, p) => sum + distanceToRoute(p, line), 0) / from.length;
}

/**
 * Scores a drawn path against the giver's map. `reached`: the path ends within
 * 0.05 of the finish. `deviationPct`: both lines are resampled to 200 points,
 * then the average distance from each point to the other line is taken both
 * ways and averaged, as a percent of map width. Null when there is no path or
 * no route.
 */
export function scoreMap(
  path: Point[],
  giver: MapView,
): { reached: boolean; deviationPct: number | null } {
  const last = path[path.length - 1];
  if (last === undefined) return { reached: false, deviationPct: null };

  const reached = giver.finish !== undefined && distance(last, giver.finish) <= REACH_DISTANCE;

  const route = giver.route;
  if (route === undefined || route.length === 0) return { reached, deviationPct: null };
  const drawn = resample(path);
  const intended = resample(route);
  const pathToRoute = meanDistanceTo(drawn, intended);
  const routeToPath = meanDistanceTo(intended, drawn);
  return { reached, deviationPct: ((pathToRoute + routeToPath) / 2) * 100 };
}

/** Every landmark name on either map, once each, in order of first appearance. */
export function landmarkNames(set: MapSet): string[] {
  const names = [...set.giver.landmarks, ...set.follower.landmarks].map((l) => l.name);
  return [...new Set(names)];
}
