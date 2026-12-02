import { MAX_POINTS_PER_LINE, type Point, type Stroke } from "@eutropia/tasks";

/**
 * A position on the map, in pixels from its top left, as fractions of its width and height.
 * Anything off the map is pulled back to its edge.
 */
export function toPoint(x: number, y: number, width: number, height: number): Point {
  const fraction = (value: number, size: number) =>
    size > 0 ? Math.min(1, Math.max(0, value / size)) : 0;
  return [fraction(x, width), fraction(y, height)];
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/**
 * Drops each point closer than `minGap` to the last one kept, so a slow hand doesn't send
 * hundreds of points in one place. The first and last points are always kept.
 */
export function simplify(points: Point[], minGap = 0.003): Point[] {
  const first = points[0];
  const last = points.at(-1);
  if (first === undefined || last === undefined || points.length === 1) return [...points];
  const kept: Point[] = [first];
  for (const point of points.slice(1, -1)) {
    if (distance(point, kept[kept.length - 1] as Point) >= minGap) kept.push(point);
  }
  kept.push(last);
  return kept;
}

/** Simplifies a line, with a wider gap each time, until it has no more points than a line may. */
export function thin(points: Point[], max = MAX_POINTS_PER_LINE): Point[] {
  let gap = 0.003;
  let thinned = simplify(points, gap);
  while (thinned.length > max) {
    gap *= 2;
    thinned = simplify(thinned, gap);
  }
  return thinned;
}

/** The lines left on the map once undo and clear have done their work, in the order drawn. */
export function linesOf(strokes: Stroke[]): Point[][] {
  let lines: Point[][] = [];
  for (const stroke of strokes) {
    if (stroke.kind === "line") lines.push(stroke.points);
    else if (stroke.kind === "undo") lines = lines.slice(0, -1);
    else lines = [];
  }
  return lines;
}
