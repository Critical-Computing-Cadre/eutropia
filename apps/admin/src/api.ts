/** The API's admin routes, on this page's own address. Every call sends the sign-in cookie. */

export type Role = "owner" | "editor" | "viewer";

export interface Me {
  name: string;
  email: string;
  teams: { id: string; name: string; role: Role }[];
}

export interface LaunchSummary {
  id: string;
  study: string;
  number: number;
  code: string;
  open: boolean;
  openedAt: string;
  /** Made by `study simulate`: simulated players, and nobody is paid. */
  simulated: boolean;
  role: Role;
}

/** A launch's bonuses, in cents, for a study that pays them (ADR 31). */
export interface Bonuses {
  /** Everything the ledger says this launch's people are owed. */
  owedCents: number;
  paidCents: number;
  /** Owed, not yet paid, and still to be tried: not uncertain, and not out of tries. */
  waitingCents: number;
  /** What the study has spent against its cap, in all its launches, with Prolific's fees. */
  spentCents: number;
  capCents: number;
  paused: { at: string; by: string } | null;
  /** When Prolific last refused the token, if it hasn't been accepted since. */
  tokenRefusedAt: string | null;
  /** Payments that are uncertain, failed or refused, newest first. */
  attention: {
    paymentId: string;
    world: number | null;
    status: string;
    problem: string | null;
    /** The world's failed and refused tries. */
    tries: number;
    at: string;
  }[];
}

export interface Monitor {
  role: Role;
  /** Null for a study that pays no bonuses. */
  bonuses: Bonuses | null;
  launch: {
    id: string;
    study: string;
    title: string;
    number: number;
    code: string;
    open: boolean;
    openedAt: string;
    closedAt: string | null;
    simulated: boolean;
  };
  counts: { starting: number; lobby: number; inWorlds: number; done: number; ais: number };
  endings: Record<string, number>;
  spending: { spentUsd: number; limitUsd: number | null };
  worlds: {
    id: string;
    /** Its place in the launch's list. Null for a world made in place of an incomplete one. */
    position: number | null;
    cell: string;
    /** It won't be complete, and a new world takes, or will take, its place. */
    replaced: boolean;
    /** For a world made in place of an incomplete one: the position it stands in for. */
    replaces: number | null;
    /** Someone in it ran out of tries at a check without a right answer. */
    flagged: boolean;
    seats: {
      key: string;
      stage: string | null;
      prolificId: string | null;
      ai: boolean;
      ending: string | null;
      away: boolean;
    }[];
  }[];
  reports: {
    at: string;
    prolificId: string | null;
    seat: string | null;
    stage: string | null;
    text: string;
  }[];
  /** The spell-check's settled messages by the channel's state, and the share that went wrong. */
  spellCheck: {
    state: string | null;
    applied: number;
    unchanged: number;
    rejected: number;
    late: number;
    failed: number;
    overBudget: number;
    /** Late, failed and rejected, as a whole percentage of all settled. */
    badPercent: number;
  }[];
  flaggedMessages: {
    at: string;
    world: number | null;
    seat: string;
    stage: string | null;
    text: string;
    /** The filter's key: a message can be flagged by more than one. */
    mediator: string;
    matched: string[];
    action: "flag" | "withhold";
  }[];
  /** Notes written for a partner that a word list flagged or withheld, newest first. */
  heldNotes: {
    /** The held item's id, which is what tells two notes apart. */
    id: string;
    at: string;
    world: number | null;
    /** The seat of the person who wrote it. */
    seat: string;
    round: number | null;
    stage: string;
    text: string;
    matched: string[];
    action: "flag" | "withhold";
  }[];
}

/** Thrown when the server says nobody is signed in. */
export class SignedOut extends Error {}

async function get<T>(path: string): Promise<T> {
  const response = await fetch(path, { credentials: "same-origin" });
  if (response.status === 401) throw new SignedOut();
  if (!response.ok) throw new Error(`The server said ${response.status}.`);
  return (await response.json()) as T;
}

export const me = () => get<Me>("/admin/me");
export const launches = () => get<{ launches: LaunchSummary[] }>("/admin/launches");
export const monitorOf = (id: string) => get<Monitor>(`/admin/launches/${id}/monitor`);
export const exportUrl = (id: string) => `/admin/launches/${id}/export`;

/** Pauses or resumes a launch's payments. A repeat changes nothing. */
export async function switchPayments(id: string, action: "pause" | "resume"): Promise<void> {
  const response = await fetch(`/admin/launches/${id}/payments/${action}`, {
    method: "POST",
    credentials: "same-origin",
    // The API takes a POST only as JSON, which a form on another site can't send.
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  if (response.status === 401) throw new SignedOut();
  if (!response.ok) throw new Error(`The server said ${response.status}.`);
}

/** True when signed in; false for a wrong email or password; throws for anything else. */
export async function signIn(email: string, password: string): Promise<boolean | "slow-down"> {
  const response = await fetch("/admin/login", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (response.status === 429) return "slow-down";
  if (response.status === 401 || response.status === 400) return false;
  if (!response.ok) throw new Error(`The server said ${response.status}.`);
  return true;
}

/** Signs out. Throws if the server didn't, so the page never shows signed out when it isn't. */
export async function signOut(): Promise<void> {
  const response = await fetch("/admin/logout", {
    method: "POST",
    credentials: "same-origin",
    // The API takes a POST only as JSON, which a form on another site can't send.
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  if (!response.ok) throw new Error(`The server said ${response.status}.`);
}
