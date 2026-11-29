/**
 * How long a message is held between being sent and being shown.
 *
 * `by-length` is the usual one for a study that wants delivery to feel like someone typing, or
 * needs time for a model to work on the message before it arrives.
 */
export type DelayRule =
  | { kind: "none" }
  | { kind: "fixed"; ms: number }
  | { kind: "by-length"; baseMs: number; perCharMs: number; capMs: number };

/** How long a message is held before it's shown, in milliseconds. */
export function delayMs(rule: DelayRule, text: string): number {
  switch (rule.kind) {
    case "none":
      return 0;
    case "fixed":
      return rule.ms;
    case "by-length": {
      // Counted as people see them: an emoji or a Chinese character is one, though it takes two
      // or more units in a JavaScript string.
      const characters = [...text].length;
      return Math.min(rule.baseMs + characters * rule.perCharMs, rule.capMs);
    }
  }
}

/**
 * When a message arrives: its own time by the rule, but never before the one ahead of it.
 *
 * Without this, a short message sent just after a long one would overtake it.
 */
export function arrivalTime(sentAt: Date, delay: number, previousArrival: Date | null): Date {
  const own = sentAt.getTime() + delay;
  return new Date(Math.max(own, previousArrival?.getTime() ?? own));
}
