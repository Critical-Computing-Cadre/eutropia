// newCode, completionUrl and entryUrl are adapted from Truman 3 (packages/recruit/src/prolific.ts).
// Copyright (c) 2026 Dominic DiFranzo, MIT license.
import { randomInt } from "node:crypto";
import { type Ending, endingsOf, type StudyDefinition } from "@eutropia/core";

/** Where Prolific records someone as done. */
export const PROLIFIC_COMPLETE_URL = "https://app.prolific.com/submissions/complete";
/** The names Prolific gives its three ids in a study's link. */
export const PROLIFIC_PARAMS = { pid: "PROLIFIC_PID", study: "STUDY_ID", session: "SESSION_ID" };

// No 0, O, 1 or I: people do copy these by hand.
const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 10;

/** A new completion code. */
export function newCode(): string {
  return Array.from(
    { length: CODE_LENGTH },
    () => CODE_LETTERS[randomInt(CODE_LETTERS.length)],
  ).join("");
}

/**
 * New codes for one launch of a study: one for each way a session can end, or one for finishing
 * only, as the study says. A study that doesn't recruit from Prolific has none.
 */
export function codesFor(study: StudyDefinition): Partial<Record<Ending, string>> {
  const recruit = study.recruit;
  // A panel's return links carry no code.
  if (recruit?.from !== "prolific") return {};
  const endings = endingsOf(study).filter(
    (ending) => recruit.codes === "each" || ending === "finished",
  );
  return Object.fromEntries(endings.map((ending) => [ending, newCode()]));
}

/** Where to send someone so Prolific records how they ended. */
export function completionUrl(base: string, code: string): string {
  return `${base}?cc=${encodeURIComponent(code)}`;
}

/** The link to paste into Prolific, which fills in the three ids for each person. */
export function entryUrl(link: string): string {
  const { pid, study, session } = PROLIFIC_PARAMS;
  const join = link.includes("?") ? "&" : "?";
  return `${link}${join}${pid}={{%${pid}%}}&${study}={{%${study}%}}&${session}={{%${session}%}}`;
}

const SETTINGS: Record<Ending, string> = {
  finished: "Completed",
  declined: "No consent, ask them to return",
  "no-partner": "Completed, or a fixed payment for their time",
  "partner-left": "Completed, or a fixed payment for their time",
  left: "Ask them to return",
  // Their own code, different from finishing, so a team can pay them less, or nothing.
  dropped: "Your choice: a smaller fixed payment, or ask them to return",
};

/** What to choose in Prolific for an ending's code. */
export function prolificSetting(ending: Ending): string {
  return SETTINGS[ending];
}

/** The longest id a recruiter can give. Prolific's are 24 characters. */
export const MAX_RECRUIT_ID_LENGTH = 64;

/**
 * Whether this could be someone's id from a recruiter: 1 to 64 characters that can be seen and
 * typed, with no spaces. Nothing more is checked, so made-up ids work in tests. Anything a
 * database can't store, such as a NUL, is refused here and not later, as an error.
 */
export function isRecruitId(value: string): boolean {
  return /^[\x21-\x7e]+$/.test(value) && value.length <= MAX_RECRUIT_ID_LENGTH;
}
