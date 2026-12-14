import { z } from "zod";
import { MARKS, MESSAGE_KINDS } from "./content.ts";
import type { Cell } from "./design.ts";
import type { Stage, StudyDefinition } from "./study.ts";
import { languageOf } from "./texts.ts";

/** How long a member's question waits for an answer, unless its line says (step 7a, call 6). */
export const DEFAULT_WINDOW_SECONDS = 45;

const seconds = z.number("must be a number of seconds").nonnegative("can't be negative");

/**
 * One thing a scripted member posts. `at` counts seconds from the round's start or, with
 * `after: window`, from the end of the round's window, so a sign-off waits for the person.
 */
export const scriptLineSchema = z.strictObject({
  at: seconds.default(0),
  after: z.enum(["start", "window"], "must be start or window").default("start"),
  /** One of the study's scripted seats, which the script's cast names. */
  seat: z.string("is missing"),
  kind: z.enum(MESSAGE_KINDS, `must be one of: ${MESSAGE_KINDS.join(", ")}`).default("text"),
  /** The words: a text's message, an image's caption, a card's line above it. */
  text: z.string().max(2000).default(""),
  /** For an image line, one of the study's images. */
  image: z.string().optional(),
  /** For a card line, one of the study's cards. */
  card: z.string().optional(),
  marks: z.array(z.enum(MARKS, `must be one of: ${MARKS.join(", ")}`)).optional(),
  /**
   * Instead of posting, the member reacts: to an earlier line, by its place in the script from 0,
   * or to the person's answer to the window, if they gave one (step 7b, call 3).
   */
  react: z
    .strictObject({
      to: z.union([z.int().nonnegative(), z.literal("answer")], {
        error: "must be a line's number from 0, or answer",
      }),
      with: z.string().min(1, "needs an emoji").max(16),
    })
    .optional(),
  /** The line quotes an earlier line, by its place in the script from 0. */
  reply: z.int("must be a line's number from 0").nonnegative().optional(),
  /**
   * The line asks the person something. A window opens as it arrives and stays open its full
   * length, whatever they do, so every round takes the same time.
   */
  window: z
    .strictObject({
      seconds: z
        .int("must be a whole number of seconds")
        .positive("must be more than 0")
        .default(DEFAULT_WINDOW_SECONDS),
      /** Up to four buttons beside the text box. The app sends a key; the server writes the text. */
      quick: z
        .array(
          z.strictObject({
            key: z.string().min(1).max(40),
            text: z.string().min(1, "can't be empty").max(80, "must be at most 80 characters"),
          }),
        )
        .max(4, "can have at most four quick replies")
        .default([]),
    })
    .optional(),
});
export type ScriptLine = z.infer<typeof scriptLineSchema>;

const person = z.strictObject({
  name: z.string("is missing").min(1, "can't be empty").max(60, "must be at most 60 characters"),
  /** One of the study's images. Without one, the app draws their initials. */
  avatar: z.string().optional(),
});

/** One round's group chat: who's in it, what they're called, and what they post when. */
export const scriptSchema = z.strictObject({
  group: person,
  /** Each scripted seat's name and picture in this round, by seat key. */
  cast: z.record(z.string(), person),
  /** Whether the group reads the person's messages, and how soon: their ticks turn read then. */
  read: z
    .union([z.strictObject({ after: seconds }), z.literal("never")], {
      error: "must be never, or after a number of seconds",
    })
    .default({ after: 5 }),
  /** The line shown for the group before it's opened. The first line's text if left out. */
  preview: z.string().max(200).optional(),
  /** How many unread messages the chat list says the group has before it's opened. */
  unread: z.int("must be a whole number").positive("must be more than 0").max(99).default(1),
  /**
   * What's in the chat before the person joins, drawn above the members' lines: a date chip
   * ("Today") or a system line ("Priya added you"), so the group looks like it already existed.
   */
  before: z
    .array(
      z.union(
        [
          z.strictObject({ date: z.string().min(1).max(40) }),
          z.strictObject({ system: z.string().min(1).max(120) }),
        ],
        { error: "must be a date or a system line, not both" },
      ),
    )
    .max(10)
    .default([]),
  lines: z.array(scriptLineSchema).min(1, "needs at least one line"),
});
export type Script = z.infer<typeof scriptSchema>;

/** A script name with `{factor}` and `{language}` filled from the cell. */
export function scriptName(
  study: Pick<StudyDefinition, "language" | "design">,
  cell: Cell,
  template: string,
): string {
  const values: Record<string, string> = { ...cell.levels, language: languageOf(study, cell) };
  return template.replace(/\{([^{}\s]+)\}/g, (whole, name: string) => values[name] ?? whole);
}

/**
 * The name of a round's script for a world in this cell: a level's for that round (a later factor
 * wins, as maps do), or the stage's own, as a practice has. Null for a round without one.
 */
export function scriptTemplateFor(study: StudyDefinition, cell: Cell, stage: Stage): string | null {
  return scriptTemplateForWritten(study, cell, stage);
}

/** A round's script for a world in this cell, or null if the round has none. */
export function scriptFor(study: StudyDefinition, cell: Cell, stage: Stage): Script | null {
  const template = scriptTemplateFor(study, cell, stage);
  if (template === null) return null;
  return study.scripts?.[scriptName(study, cell, template)] ?? null;
}

/** The script's window line, if it has one. */
export function windowLine(script: Script): ScriptLine | undefined {
  return script.lines.find((line) => line.window !== undefined);
}

/**
 * When each line comes, in seconds from the round's start, in the script's order. A line after
 * the window counts from when the window closes: its line's time plus its length.
 */
export function scriptLineTimes(script: Script): number[] {
  const opens = windowLine(script);
  const closes = opens?.window ? opens.at + opens.window.seconds : 0;
  return script.lines.map((line) => (line.after === "window" ? closes + line.at : line.at));
}

type Problem = (path: (string | number)[], message: string) => void;

/** What a study's scripts can get wrong, and what the cells that choose them can. */
export function checkScripts(
  study: Pick<
    StudyDefinition,
    "seats" | "scripts" | "media" | "cards" | "design" | "language" | "tellings" | "chats"
  >,
  placed: { stage: Stage; path: (string | number)[] }[],
  problem: Problem,
): void {
  const scripted = new Set(study.seats.filter((seat) => seat.scripted).map((seat) => seat.key));
  // Members who seem to be people and aren't are deception, which the debrief has to explain.
  if (scripted.size > 0 && study.tellings.debrief === undefined) {
    problem(
      ["seats"],
      "scripted seats are presented as people, which is deception, so the study needs tellings.debrief",
    );
  }
  study.seats.forEach((seat, at) => {
    if (seat.scripted && seat.agent !== undefined) {
      problem(
        ["seats", at, "agent"],
        "a scripted seat posts its script, so it can't have an agent",
      );
    }
  });
  // A script's round starts when its one person opens the group, so there's only ever one.
  const people = study.seats.filter((seat) => !seat.scripted && seat.agent === undefined);
  if (scripted.size > 0 && people.length !== 1) {
    problem(
      ["seats"],
      `a study with scripted seats has exactly one seat for a person, and this has ${people.length}`,
    );
  }
  const image = (name: string | undefined, path: (string | number)[]) => {
    if (name !== undefined && !study.media?.[name]) {
      problem(path, `there's no image called "${name}" in media`);
    }
  };

  (study.chats ?? []).forEach((chat, at) => {
    image(chat.avatar, ["chats", at, "avatar"]);
  });
  const chatKeys = (study.chats ?? []).map((chat) => chat.key);
  for (const used of new Set(chatKeys.filter((name, at) => chatKeys.indexOf(name) !== at))) {
    problem(["chats"], `the key "${used}" is used twice`);
  }

  // The rounds each script is used in, so its times can be checked against their length.
  const used = new Map<string, Stage[]>();
  const rounds = placed.filter(({ stage }) => stage.step === "activity" && stage.round);
  const cellsOf = allCells(study);
  for (const { stage, path } of rounds) {
    let missing = false;
    for (const cell of cellsOf) {
      const template = scriptTemplateForWritten(study, cell, stage);
      if (template === null) continue;
      const name = scriptName(study, cell, template);
      used.set(name, [...(used.get(name) ?? []), stage]);
      // A level's own name is checked with the level, below. This is the stage's.
      const ownName = stage.step === "activity" && template === stage.script;
      if (ownName && !study.scripts?.[name] && !missing) {
        missing = true;
        const where = cell.key === "all" ? "" : ` in the cell ${cell.key}`;
        problem(
          [...path, "script"],
          `${stage.key}'s script is "${name}"${where}, and there's no script called that`,
        );
      }
    }
  }

  for (const [name, script] of Object.entries(study.scripts ?? {})) {
    const at = ["scripts", name];
    image(script.group.avatar, [...at, "group", "avatar"]);
    for (const [seat, member] of Object.entries(script.cast)) {
      if (!scripted.has(seat)) problem([...at, "cast", seat], `${seat} isn't a scripted seat`);
      image(member.avatar, [...at, "cast", seat, "avatar"]);
    }
    const times = scriptLineTimes(script);
    let windows = 0;
    const hasWindow = script.lines.some((line) => line.window !== undefined);
    script.lines.forEach((line, lineAt) => {
      const path = [...at, "lines", lineAt];
      if (!scripted.has(line.seat) || !script.cast[line.seat]) {
        problem([...path, "seat"], `${line.seat} isn't a scripted seat in this script's cast`);
      }
      if (line.kind === "image" && line.image === undefined) {
        problem([...path, "image"], "an image line needs its image");
      }
      if (line.kind === "card" && line.card === undefined) {
        problem([...path, "card"], "a card line needs its card");
      }
      image(line.image, [...path, "image"]);
      if (line.card !== undefined && !study.cards?.[line.card]) {
        problem([...path, "card"], `there's no card called "${line.card}" in cards`);
      }
      if (line.window) {
        windows += 1;
        if (windows > 1) problem([...path, "window"], "a round can open only one window");
      }
      // A reaction or a quote points back at an earlier line, which is posted by then.
      const earlier = (to: number, where: (string | number)[]) => {
        if (to >= lineAt) problem(where, `the script has no line ${to} before this one`);
      };
      if (line.reply !== undefined) earlier(line.reply, [...path, "reply"]);
      if (line.react) {
        const worded =
          line.text !== "" ||
          line.image !== undefined ||
          line.card !== undefined ||
          line.window !== undefined ||
          line.reply !== undefined;
        if (worded) {
          problem([...path, "react"], "a reaction line has no words, image, card or window");
        }
        if (line.react.to === "answer") {
          if (line.after !== "window") {
            problem([...path, "react", "to"], "a reaction to the answer comes after: window");
          }
        } else {
          earlier(line.react.to, [...path, "react", "to"]);
        }
      }
      if (line.after === "window" && !hasWindow) {
        problem([...path, "after"], "there's no window in this script to come after");
      }
      const when = times[lineAt] ?? 0;
      // A line waits for the one above it, so one timed sooner would come late, and a reaction
      // or a quote could seem to come before its line.
      const above = times[lineAt - 1];
      if (above !== undefined && when < above) {
        problem(
          [...path, "at"],
          `comes at ${when} seconds, before the line above it at ${above}, and lines come in order`,
        );
      }
      const ends = when + (line.window?.seconds ?? 0);
      for (const stage of used.get(name) ?? []) {
        const length = stage.step === "activity" ? stage.seconds : null;
        if (length !== null && ends > length) {
          problem(
            [...path, "at"],
            `comes at ${ends} seconds, after ${stage.key} ends at ${length}`,
          );
        }
      }
    });
  }

  // Every cell's round has to find the script its levels name.
  (study.design?.factors ?? []).forEach((factor, factorAt) => {
    factor.levels.forEach((level, levelAt) => {
      for (const [round, given] of Object.entries(level.rounds)) {
        if (given.script === undefined) continue;
        const template = given.script;
        for (const cell of cellsOf) {
          if (cell.levels[factor.key] !== level.key) continue;
          const name = scriptName(study, cell, template);
          if (!study.scripts?.[name]) {
            problem(
              ["design", "factors", factorAt, "levels", levelAt, "rounds", round, "script"],
              `in the cell ${cell.key} this is "${name}", and there's no script called that`,
            );
            break;
          }
        }
      }
    });
  });
}

/** Every cell of a study, as it's written: the same as `cells`, without needing a frozen study. */
function allCells(study: Pick<StudyDefinition, "design">): Cell[] {
  let made: Cell[] = [{ key: "", levels: {} }];
  for (const factor of study.design?.factors ?? []) {
    made = made.flatMap((cell) =>
      factor.levels.map((level) => ({
        key: cell.key === "" ? level.key : `${cell.key}.${level.key}`,
        levels: { ...cell.levels, [factor.key]: level.key },
      })),
    );
  }
  return study.design ? made : [{ key: "all", levels: {} }];
}

function scriptTemplateForWritten(
  study: Pick<StudyDefinition, "design">,
  cell: Cell,
  stage: Stage,
): string | null {
  if (stage.step !== "activity" || !stage.round) return null;
  let script = stage.script ?? null;
  for (const factor of study.design?.factors ?? []) {
    const level = factor.levels.find((candidate) => candidate.key === cell.levels[factor.key]);
    const given = level?.rounds[String(stage.round.number)]?.script;
    if (given !== undefined) script = given;
  }
  return script;
}
