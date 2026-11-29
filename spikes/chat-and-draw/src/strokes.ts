/**
 * A drawing as data. Points are fractions of the panel, 0 to 1, so a drawing means the same thing
 * on a phone and on a wide screen. Nothing here knows about React or the screen.
 */
export interface Point {
  x: number;
  y: number;
  /** Milliseconds since the stroke began. */
  t: number;
}
export type Stroke = Point[];
export interface Drawing {
  strokes: Stroke[];
}

export const empty: Drawing = { strokes: [] };

export function begin(d: Drawing, p: Point): Drawing {
  return { strokes: [...d.strokes, [p]] };
}

/** Adds to the last stroke, or starts one if there isn't any. */
export function extend(d: Drawing, p: Point): Drawing {
  const last = d.strokes.at(-1);
  if (!last) return begin(d, p);
  return { strokes: [...d.strokes.slice(0, -1), [...last, p]] };
}

export function undo(d: Drawing): Drawing {
  return { strokes: d.strokes.slice(0, -1) };
}

export function clear(_d: Drawing): Drawing {
  return empty;
}

const clamp = (n: number) => Math.min(1, Math.max(0, n));

/** A position in points on the panel, as fractions of its size. */
export function toFraction(
  px: number,
  py: number,
  width: number,
  height: number,
): { x: number; y: number } {
  return { x: clamp(px / width), y: clamp(py / height) };
}
