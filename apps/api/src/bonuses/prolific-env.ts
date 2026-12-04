import { createProlificClient, type ProlificClient } from "@eutropia/recruit";

/** How long one call to Prolific may take before it's given up as unanswered. */
const PROLIFIC_TIMEOUT_MS = 30_000;

export const PAYMENTS_ON = "Prolific payments: on";
export const PAYMENTS_OFF = "Prolific payments: off";
export const PAYMENTS_OFF_HERE =
  "Prolific payments: off (only in production, or with PROLIFIC_API_URL for a stand-in)";

/**
 * The Prolific client the environment asks for, and a line saying whether payments are on. With no
 * PROLIFIC_TOKEN there's none. With PROLIFIC_API_URL (for tests, a stand-in) the client goes
 * there. Without it the client would go to the real Prolific, which is only done in production,
 * so a token left in a developer's .env never pays anyone. The line never holds the token.
 */
export function prolificFromEnv(
  env: Record<string, string | undefined>,
  send: typeof fetch = fetch,
): { client: ProlificClient | null; says: string } {
  const token = env.PROLIFIC_TOKEN;
  if (!token) return { client: null, says: PAYMENTS_OFF };
  const apiUrl = env.PROLIFIC_API_URL;
  if (!apiUrl && env.NODE_ENV !== "production") return { client: null, says: PAYMENTS_OFF_HERE };
  const client = createProlificClient({
    token,
    ...(apiUrl ? { apiUrl } : {}),
    // A call that never answers would hold the study's lock and this copy's payer for ever.
    fetch: (input, init) =>
      send(input, { ...init, signal: AbortSignal.timeout(PROLIFIC_TIMEOUT_MS) }),
  });
  return { client, says: PAYMENTS_ON };
}
