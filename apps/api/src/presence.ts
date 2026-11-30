import { PING_EVERY_MS } from "@eutropia/core";
import { connections } from "@eutropia/db";
import { gt, sql } from "drizzle-orm";

/** A connection row not refreshed for this long belongs to a copy that has died. */
export const STALE_AFTER_MS = 3 * PING_EVERY_MS;

/** True of a connection that's still being kept alive by the copy that holds it. */
export function fresh() {
  return gt(
    connections.seenAt,
    sql`clock_timestamp() - ${`${STALE_AFTER_MS} milliseconds`}::interval`,
  );
}

/** The same, for a query written by hand, where `c` is the connections table. */
export const FRESH_C = sql`c.seen_at > clock_timestamp() - ${`${STALE_AFTER_MS} milliseconds`}::interval`;
