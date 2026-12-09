import { type FlowView, fill, type Question, type Texts } from "@eutropia/core";
import { amountText, type SplitValues, splitReady, withZeros } from "./answers";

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

/** A page's answers so far, by question key. A split's answer is a whole number for each row. */
export type Values = Record<string, string | number | SplitValues>;

/** Whether a question has anything in it yet. A split counts once any row is given. */
function begun(value: Values[string] | undefined): boolean {
  if (value === undefined) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (typeof value === "number") return true;
  return Object.keys(value).length > 0;
}

/** Whether a question's answer could be sent as it is. */
function answered(question: Question, value: Values[string] | undefined): boolean {
  if (question.kind === "split") {
    // Begun, a split has to add up, even an optional one: the server would refuse it otherwise.
    if (!begun(value)) return question.optional;
    return typeof value === "object" && splitReady(question, value);
  }
  return question.optional || begun(value);
}

/**
 * The keys of questions that can't be sent yet: required ones with no answer, and splits, required
 * or begun, that don't add up.
 */
export function missing(questions: Question[], values: Values): string[] {
  return questions
    .filter((question) => !answered(question, values[question.key]))
    .map((question) => question.key);
}

/**
 * The questions passed over: those missing that come before the last one with anything in it.
 * Continue is off until nothing is missing, and these are the ones to name meanwhile.
 */
export function skipped(questions: Question[], values: Values): string[] {
  const last = questions.findLastIndex((question) => begun(values[question.key]));
  if (last < 0) return [];
  const lacking = missing(questions, values);
  return questions
    .slice(0, last)
    .filter((question) => lacking.includes(question.key))
    .map((question) => question.key);
}

/**
 * The questions to name while Continue is off: those passed over, or else, once something on the
 * page is answered, the first one still needed. An untouched page names nothing.
 */
export function stillNeeded(questions: Question[], values: Values): string[] {
  const passed = skipped(questions, values);
  if (passed.length > 0) return passed;
  // An untouched page says nothing: the person hasn't done anything wrong yet.
  const touched = questions.some((question) => begun(values[question.key]));
  return touched ? missing(questions, values).slice(0, 1) : [];
}

/**
 * The answers as they're sent. A split with no rows left (begun, then cleared) isn't sent, as an
 * optional question left unanswered isn't; a split with rows has its empty ones sent as zeros.
 */
export function sendable(questions: Question[], values: Values): Values {
  const sent: Values = { ...values };
  for (const question of questions) {
    const value = values[question.key];
    if (question.kind !== "split" || typeof value !== "object") continue;
    if (Object.keys(value).length === 0) delete sent[question.key];
    else sent[question.key] = withZeros(question, value);
  }
  return sent;
}

/**
 * What's wrong, naming the questions at fault by their number on the page. Empty if none. Splits
 * are told what to add up to; the rest still need an answer.
 */
export function needsAnswerText(questions: Question[], keys: string[], texts: Texts): string {
  const numbers: number[] = [];
  const sentences: string[] = [];
  questions.forEach((question, index) => {
    if (!keys.includes(question.key)) return;
    if (question.kind === "split") {
      sentences.push(
        fill(texts.needsTotal, {
          number: index + 1,
          total: amountText(question, question.total),
        }),
      );
    } else numbers.push(index + 1);
  });
  if (numbers.length === 1) {
    sentences.unshift(fill(texts.needsAnswerOne, { number: numbers[0] ?? 0 }));
  }
  if (numbers.length > 1) {
    const last = numbers.pop() ?? 0;
    sentences.unshift(
      fill(texts.needsAnswerMany, { numbers: numbers.join(texts.listComma), last }),
    );
  }
  return sentences.join(" ");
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

/**
 * A panel's id for this person (ADR 40), from `id=` in the address. Null if there's none. Like
 * Prolific's, it stays in the address, so a reload or the way back from a survey keeps it.
 */
export function linkIdFrom(url: string | null | undefined): string | null {
  return param(url, "id");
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
  texts: Texts,
): string {
  const which = round.practice
    ? texts.practiceRound
    : round.of === null
      ? fill(texts.roundNumber, { number: round.number })
      : fill(texts.roundOf, { number: round.number, of: round.of });
  if (drawing === null) return which;
  return fill(texts.roundWithRole, {
    round: which,
    role: drawing ? texts.roleDrawing : texts.roleGiving,
  });
}

/**
 * The round the top bar names, or null where there's none: in a round, which one and what this
 * person does in it; on a round's score, which one of how many.
 */
export function roundLabel(view: FlowView, texts: Texts): string | null {
  if (view.kind === "activity" && view.round) {
    return roundText(view.round, view.task?.kind === "map" ? view.task.canDraw : null, texts);
  }
  if (view.kind === "score") {
    return roundText({ number: view.round, practice: false, of: view.rounds }, null, texts);
  }
  return null;
}

/** How far a drawing strayed from the route, for the score screen. A dash if nothing was drawn. */
export function deviationText(percent: number | null, texts: Texts): string {
  return percent === null ? "—" : fill(texts.deviationValue, { percent: Math.round(percent) });
}
