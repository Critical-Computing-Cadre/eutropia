import type { Cell } from "./design.ts";
import { interfaceTexts, type TextKey, type Texts } from "./interface-texts.ts";
import type { StudyDefinition } from "./study.ts";

/** The slots a template names, in order: "Step {step} of {of}" has step and of. */
export function slotsOf(template: string): string[] {
  return [...template.matchAll(/\{([^{}\s]+)\}/g)].map((match) => match[1] ?? "");
}

/** A template with its slots filled. A slot with no value is left as written, so it shows. */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{([^{}\s]+)\}/g, (whole, name: string) =>
    name in values ? String(values[name]) : whole,
  );
}

/**
 * The language a seat sees: its cell's, where a level sets one (a later factor wins, as maps do),
 * or else the study's. Before a seat has a world there's no cell, so it's the study's.
 */
export function languageOf(
  study: Pick<StudyDefinition, "language" | "design">,
  cell: Cell | null,
): string {
  let language = study.language ?? "en";
  if (!cell) return language;
  for (const factor of study.design?.factors ?? []) {
    const level = factor.levels.find((candidate) => candidate.key === cell.levels[factor.key]);
    if (level?.language !== undefined) language = level.language;
  }
  return language;
}

/** Every language a study can show: its own, and any a level sets. */
export function languagesOf(study: Pick<StudyDefinition, "language" | "design">): string[] {
  const levels = (study.design?.factors ?? []).flatMap((factor) =>
    factor.levels.flatMap((level) => (level.language === undefined ? [] : [level.language])),
  );
  return [...new Set([study.language ?? "en", ...levels])];
}

const RIGHT_TO_LEFT = new Set(["ar", "fa", "he", "ps", "sd", "ug", "ur", "yi"]);

/** Which way a language's text runs, for the page's `dir`. */
export function dirOf(language: string): "ltr" | "rtl" {
  const primary = language.split("-")[0]?.toLowerCase() ?? "";
  return RIGHT_TO_LEFT.has(primary) ? "rtl" : "ltr";
}

/**
 * The app's words for one language: the English table, then the notices the study set in its
 * settings, then the study's own words for that language.
 */
export function textsFor(
  study: Pick<StudyDefinition, "dropout" | "reports" | "texts">,
  language: string,
): Texts {
  const texts: Texts = { ...interfaceTexts };
  const others = study.dropout.others;
  if (typeof others === "object" && others.notice !== undefined) texts.partnerLeft = others.notice;
  if (study.reports?.notice !== undefined) texts.chatEnded = study.reports.notice;
  if (study.reports?.confirm !== undefined) texts.reportConfirm = study.reports.confirm;
  for (const [key, text] of Object.entries(study.texts?.[language] ?? {})) {
    if (key in interfaceTexts) texts[key as TextKey] = text;
  }
  return texts;
}
