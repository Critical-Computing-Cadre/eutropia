// Adapted from Truman 3 (packages/recruit/src/prolific.ts): ProlificError, createProlificClient
// with setUpBonus and payBonus, and its request and error-message helpers.
// Copyright (c) 2026 Dominic DiFranzo, MIT license.
import { PROBLEM_MAX } from "@eutropia/core";

export const PROLIFIC_API_URL = "https://api.prolific.com";
/** Prolific's recommended limit for one bonus request. */
export const BONUSES_PER_REQUEST = 200;

export class ProlificError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** What Prolific says a set-up bonus will cost. All in cents. */
export interface BonusSetup {
  id: string;
  amountCents: number;
  feesCents: number;
  vatCents: number;
  totalCents: number;
}

function withoutTrailingSlashes(address: string): string {
  let end = address.length;
  while (end > 0 && address.charAt(end - 1) === "/") {
    end -= 1;
  }
  return address.slice(0, end);
}

/** Plain text from Prolific is used only if it's short and isn't a web page. */
const PLAIN_TEXT_MAX = 200;
const SAFE_ID = /^[A-Za-z0-9]{1,64}$/;

const isCents = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;

function errorMessage(body: unknown): string | null {
  if (typeof body === "string") {
    return body === "" || body.length > PLAIN_TEXT_MAX || body.startsWith("<") ? null : body;
  }
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const outer = body as { error?: unknown; detail?: unknown; title?: unknown };
  const found = outer.error && typeof outer.error === "object" ? outer.error : outer;
  const { detail, title } = found as { detail?: unknown; title?: unknown };
  const message = detail ?? title ?? (typeof outer.error === "string" ? outer.error : null);
  if (message === null || message === undefined) {
    return null;
  }
  return typeof message === "string" ? message : JSON.stringify(message);
}

/**
 * Talks to Prolific as one person, with their token (ADR 17). The token goes only in the
 * authorization header. Nothing thrown from here holds it, whatever Prolific's answer says.
 */
export function createProlificClient({
  token,
  apiUrl = PROLIFIC_API_URL,
  fetch: send = fetch,
}: {
  token: string;
  apiUrl?: string;
  fetch?: typeof fetch;
}) {
  const base = withoutTrailingSlashes(apiUrl);

  /** Prolific's words, without the token if it was echoed, and short enough to record. */
  const safe = (text: string): string =>
    (token === "" ? text : text.split(token).join("[token]")).slice(0, PROBLEM_MAX);

  const request = async <T>(method: string, path: string, body?: object): Promise<T> => {
    let response: Response;
    try {
      response = await send(`${base}${path}`, {
        method,
        headers: {
          authorization: `Token ${token}`,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      // What the call did is unknown. The cause is dropped, since it could quote the request.
      throw new Error(`Could not reach Prolific for ${method} ${path}.`);
    }
    let text: string;
    try {
      text = await response.text();
    } catch {
      throw new Error(`Could not read Prolific's answer to ${method} ${path}.`);
    }
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Some of Prolific's answers are plain text.
    }
    if (!response.ok) {
      throw new ProlificError(
        response.status,
        safe(errorMessage(parsed) ?? `Prolific answered with an error (${response.status}).`),
      );
    }
    return parsed as T;
  };

  return {
    /** Sets up a bonus and says what it'll cost. This doesn't pay anyone yet. */
    setUpBonus: async (
      studyId: string,
      bonuses: readonly { submissionId: string; cents: number }[],
    ): Promise<BonusSetup> => {
      if (bonuses.length === 0) {
        throw new Error("A bonus needs at least one person.");
      }
      if (bonuses.length > BONUSES_PER_REQUEST) {
        throw new Error(`A bonus can have at most ${BONUSES_PER_REQUEST} people.`);
      }
      if (!SAFE_ID.test(studyId)) {
        throw new Error("The study id must be 1 to 64 letters and digits.");
      }
      for (const { submissionId, cents } of bonuses) {
        // The id goes into a CSV line, so a comma or newline would add to someone's bonus.
        if (!SAFE_ID.test(submissionId)) {
          throw new Error("A submission id must be 1 to 64 letters and digits.");
        }
        if (!Number.isSafeInteger(cents) || cents <= 0) {
          throw new Error("A bonus must be a whole, positive number of cents.");
        }
      }
      const created = await request<{
        id: string;
        amount?: number;
        fees?: number;
        vat?: number;
        total_amount?: number;
      }>("POST", "/api/v1/submissions/bonus-payments/", {
        study_id: studyId,
        csv_bonuses: bonuses
          .map(({ submissionId, cents }) => `${submissionId},${(cents / 100).toFixed(2)}`)
          .join("\n"),
      });
      const { id, amount, fees, vat, total_amount: total } = created;
      const missing = [
        ["id", typeof id === "string" && id !== ""],
        ["amount", isCents(amount)],
        ["fees", isCents(fees)],
        ["vat", isCents(vat)],
        ["total_amount", isCents(total)],
      ]
        .filter(([, ok]) => !ok)
        .map(([name]) => name);
      if (missing.length > 0) {
        throw new ProlificError(502, `Prolific's answer was missing ${missing.join(", ")}.`);
      }
      return {
        id: id as string,
        amountCents: amount as number,
        feesCents: fees as number,
        vatCents: vat as number,
        totalCents: total as number,
      };
    },

    /** Prolific warns that repeating this call pays people again, so call it once per bonus. */
    payBonus: (bonusId: string) =>
      request("POST", `/api/v1/bulk-bonus-payments/${bonusId}/pay/`, {}),
  };
}

export type ProlificClient = ReturnType<typeof createProlificClient>;
