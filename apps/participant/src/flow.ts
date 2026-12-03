import type { FlowView, Question } from "@eutropia/core";

/**
 * Whole seconds until `endsAt`. `serverNow` is the server's time when the app was told, and
 * `receivedAt` and `at` are readings of the device's steady clock, then and now. The device's
 * wall clock is never used: it can be wrong, and someone can change it.
 */
export function secondsLeft(
  endsAt: string,
  serverNow: string,
  receivedAt: number,
  at: number,
): number {
  const whenTold = Date.parse(endsAt) - Date.parse(serverNow);
  return Math.max(0, Math.ceil((whenTold - (at - receivedAt)) / 1000));
}

/**
 * Whole seconds since `since`, counted the same way: the server's reckoning when the app was
 * told, moved on by the device's steady clock. Never less than nothing.
 */
export function secondsSince(
  since: string,
  serverNow: string,
  receivedAt: number,
  at: number,
): number {
  const whenTold = Date.parse(serverNow) - Date.parse(since);
  return Math.max(0, Math.floor((whenTold + (at - receivedAt)) / 1000));
}

/** "3:42" */
export function clockText(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export type Values = Record<string, string | number>;

/** The keys of required questions that have no answer yet. */
export function missing(questions: Question[], values: Values): string[] {
  return questions
    .filter((question) => {
      const value = values[question.key];
      const blank = value === undefined || (typeof value === "string" && value.trim() === "");
      return blank && !question.optional;
    })
    .map((question) => question.key);
}

/** One sentence naming the questions at fault by their number on the page. Empty if none. */
export function needsAnswerText(questions: Question[], keys: string[]): string {
  const numbers = questions
    .map((question, index) => (keys.includes(question.key) ? index + 1 : 0))
    .filter((number) => number > 0);
  if (numbers.length === 0) return "";
  if (numbers.length === 1) return `Question ${numbers[0]} still needs an answer.`;
  const last = numbers.pop();
  return `Questions ${numbers.join(", ")} and ${last} still need an answer.`;
}

/** A study's code, from the address the app was opened with. It's public: everyone gets the same. */
export function studyFrom(url: string | null | undefined): string | null {
  const found = url?.match(/[?&]study=([^&#]+)/);
  return found?.[1] ? decodeURIComponent(found[1]) : null;
}

/** One value from an address's query, decoded. Null if it's missing or empty. */
function param(url: string | null | undefined, name: string): string | null {
  const found = url?.match(new RegExp(`[?&]${name}=([^&#]*)`));
  if (!found?.[1]) return null;
  try {
    return decodeURIComponent(found[1].replaceAll("+", " "));
  } catch {
    return null;
  }
}

/**
 * What Prolific put in the address for this person: their id, and Prolific's names for the study
 * and for this go at it. Null if there's no id. The id stays in the address, so a reload, or the
 * way back from a survey, is still the same person in a browser that keeps nothing.
 */
export function prolificFrom(
  url: string | null | undefined,
): { pid: string; study?: string; session?: string } | null {
  const pid = param(url, "PROLIFIC_PID");
  if (!pid) return null;
  const study = param(url, "STUDY_ID");
  const session = param(url, "SESSION_ID");
  return { pid, ...(study ? { study } : {}), ...(session ? { session } : {}) };
}

/** The stage a survey sent someone back from, if the app was opened that way. */
export function backFrom(url: string | null | undefined): string | null {
  const found = url?.match(/[?&]back=([^&#]+)/);
  return found?.[1] ? decodeURIComponent(found[1]) : null;
}

/** The address that brings someone back into this seat, saying which stage they left from. */
export function returnAddress(current: string, stage: string): string {
  const [beforeHash = ""] = current.split("#");
  const [base = "", query = ""] = beforeHash.split("?");
  const kept = query.split("&").filter((part) => part !== "" && !part.startsWith("back="));
  return `${base}?${[...kept, `back=${encodeURIComponent(stage)}`].join("&")}`;
}

/** Puts the way back into a link's address, where the study's file wrote `{return}`. */
export function fillReturn(url: string, address: string): string {
  return url.replaceAll("{return}", encodeURIComponent(address));
}

/**
 * What the top bar says in a round: which one, and what this person does in it. `drawing` is
 * null when there's no map to say anything about, and `of` is null when it isn't known.
 */
export function roundText(
  round: { number: number; practice: boolean; of: number | null },
  drawing: boolean | null,
): string {
  const which = round.practice
    ? "Practice round"
    : round.of === null
      ? `Round ${round.number}`
      : `Round ${round.number} of ${round.of}`;
  if (drawing === null) return which;
  return `${which} · ${drawing ? "You're drawing the route" : "You're giving directions"}`;
}

/**
 * The round the top bar names, or null where there's none: in a round, which one and what this
 * person does in it; on a round's score, which one of how many.
 */
export function roundLabel(view: FlowView): string | null {
  if (view.kind === "activity" && view.round) {
    return roundText(view.round, view.task?.kind === "map" ? view.task.canDraw : null);
  }
  if (view.kind === "score") {
    return roundText({ number: view.round, practice: false, of: view.rounds }, null);
  }
  return null;
}

/** How far a drawing strayed from the route, for the score screen. A dash if nothing was drawn. */
export function deviationText(percent: number | null): string {
  return percent === null ? "—" : `${Math.round(percent)}% of the map's width`;
}
