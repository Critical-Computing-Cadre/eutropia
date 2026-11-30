import type { Usage } from "./types.ts";

/**
 * Dollars per million tokens, from Anthropic's published prices on 2026-11-30. Update this table
 * when prices change: every recorded cost is worked out from it at the time of the call.
 * Cache writes are 1.25 times the input price, for the default five-minute cache.
 */
export const PRICES_AS_OF = "2026-11-30";

const PER_MILLION: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
};

/** What a call cost, in dollars, or null for a model with no price in the table. */
export function costUsd(model: string, usage: Usage): number | null {
  const price = PER_MILLION[model];
  if (!price) return null;
  return (
    (usage.inputTokens * price.input +
      usage.outputTokens * price.output +
      usage.cacheReadTokens * price.cacheRead +
      usage.cacheWriteTokens * price.input * 1.25) /
    1_000_000
  );
}
