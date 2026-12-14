import { cells, type StudyDefinition } from "@eutropia/core";
import { resolveFeatures } from "@eutropia/features";
import { readCsv } from "./csv.ts";

/**
 * The fields the analysis needs: each item of the Report's logging lists (Sections 3.3 to 3.7)
 * and of the Blame and Verdict studies' case studies, with the export's file and column that hold it, and when it
 * may be empty. The export test and `study simulate` check a run against it, and the codebook
 * prints it. An item the export can't hold yet is in `MISSING`, not here.
 */
export interface RequiredField {
  /** What's asked for, in the source's words. */
  item: string;
  /** Where it's asked for: "Report §3.4", "Blame case study" or "Verdict case study". */
  source: string;
  file: string;
  column: string;
  /** When it may be empty, in words. Left out, it never may. */
  emptyWhen?: string;
  /** The same, as a test of one row. */
  mayBeEmpty?: (row: Row, known: Known) => boolean;
  /**
   * Whether it may be empty in any row of this study's run, for a reason the export's rows can't
   * show. `requiredFor` reads it.
   */
  mayBeEmptyIn?: (study: StudyDefinition) => boolean;
  /** Whether a run of this study should have it. Left out, every study should. */
  appliesTo?: (study: StudyDefinition) => boolean;
  /** Whether a run may have no rows of it, as a run with nothing rejected has no rejections. */
  rowsOptional?: boolean;
  /** Whether this run may have no rows of it, for a field whose rows depend on how far people got. */
  mayHaveNoRows?: (files: Map<string, string>) => boolean;
}

/** An item the export can't hold yet. The full check fails on each, until it can. */
export interface MissingField {
  item: string;
  source: string;
  why: string;
}

type Row = Record<string, string>;

/** What the checks need to know about the whole export: who withdrew. */
export interface Known {
  /** `world_id:seat` of everyone who withdrew. */
  withdrawnSeats: Set<string>;
  withdrawnPeople: Set<string>;
  /** Worlds where someone withdrew: every model call's input there is emptied. */
  withdrawnWorlds: Set<string>;
  /** Messages whose sender withdrew. */
  withdrawnMessages: Set<string>;
}

const seatWithdrew = (seatColumn: string) => (row: Row, known: Known) =>
  known.withdrawnSeats.has(`${row.world_id}:${row[seatColumn]}`);
const personWithdrew = (row: Row, known: Known) =>
  known.withdrawnPeople.has(row.participant_id ?? "");
const always = () => true;
/** Whether anyone in the run finished: they went through every round, to its end. */
const nobodyFinished = (files: Map<string, string>) =>
  !readCsv(files.get("people.csv") ?? "").some((row) => row.ending === "finished");

const has = {
  rounds: (study: StudyDefinition) =>
    study.flow.some((stage) => stage.step === "activity" && stage.task !== undefined),
  spellCheck: (study: StudyDefinition) =>
    study.mediators.some((mediator) => mediator.kind === "spell-check"),
  filter: (study: StudyDefinition) =>
    study.mediators.some((mediator) => mediator.kind === "filter"),
  noteFilter: (study: StudyDefinition) =>
    study.mediators.some((mediator) => mediator.kind === "filter" && mediator.notes !== undefined),
  models: (study: StudyDefinition) => Object.keys(study.models ?? {}).length > 0,
  labels: (study: StudyDefinition) =>
    study.channels.some(
      (channel) => channel.label !== null || Object.keys(channel.states).length > 0,
    ),
  states: (study: StudyDefinition) =>
    study.channels.some((channel) => Object.keys(channel.states).length > 0),
  checks: (study: StudyDefinition) => study.flow.some((stage) => stage.step === "check"),
  questions: (study: StudyDefinition) => study.flow.some((stage) => stage.step === "questions"),
  holds: (study: StudyDefinition) =>
    study.flow.some((stage) => stage.step === "questions" && (stage.holds?.length ?? 0) > 0),
  bonuses: (study: StudyDefinition) => study.bonuses !== undefined,
  recruits: (study: StudyDefinition) => study.recruit !== undefined,
  withdraw: (study: StudyDefinition) => study.flow.some((stage) => stage.step === "withdraw"),
  scripts: (study: StudyDefinition) => study.seats.some((seat) => seat.scripted),
  messenger: (study: StudyDefinition) =>
    study.platform.template === "messenger" && study.seats.some((seat) => seat.scripted),
  /** A Messenger study whose members react from their scripts, so every run has reactions. */
  reacting: (study: StudyDefinition) =>
    study.platform.template === "messenger" &&
    Object.values(study.scripts ?? {}).some((script) =>
      script.lines.some((line) => line.react !== undefined),
    ),
  windows: (study: StudyDefinition) =>
    Object.values(study.scripts ?? {}).some((script) =>
      script.lines.some((line) => line.window !== undefined),
    ),
};

const R33 = "Report §3.3";
const R34 = "Report §3.4";
const R35 = "Report §3.5";
const R36 = "Report §3.6";
const R37 = "Report §3.7";
const CASE = "Blame case study";
const VERDICT = "Verdict case study";

export const REQUIRED_FIELDS: RequiredField[] = [
  // The model, pinned, and every request and reply.
  ...(["provider", "model_asked", "settings", "status", "recorded_at"] as const).map(
    (column): RequiredField => ({
      item: "every model request and reply, with the model and its settings",
      source: R33,
      file: "model_calls.csv",
      column,
      appliesTo: has.models,
    }),
  ),
  ...(["key_id", "endpoint"] as const).map(
    (column): RequiredField => ({
      item: "which provider, version and key each call used (the IRB's question)",
      source: CASE,
      file: "model_calls.csv",
      column,
      emptyWhen: "no call was made (over-budget, or no provider)",
      mayBeEmpty: (row) => row.status === "over-budget" || (row.reason ?? "").startsWith("no "),
      appliesTo: has.models,
    }),
  ),
  {
    item: "the model that answered",
    source: R33,
    file: "model_calls.csv",
    column: "model_answered",
    emptyWhen: "the call got no answer (failed, refused or over-budget)",
    mayBeEmpty: (row) => !["ok", "late"].includes(row.status ?? ""),
    appliesTo: has.models,
  },
  {
    item: "every model request",
    source: R33,
    file: "model_calls.csv",
    column: "input",
    emptyWhen: "someone in the world withdrew",
    mayBeEmpty: (row, known) => known.withdrawnWorlds.has(row.world_id ?? ""),
    appliesTo: has.models,
  },
  {
    item: "every model reply",
    source: R33,
    file: "model_calls.csv",
    column: "output",
    emptyWhen: "the call got no answer, or it was made for someone who withdrew",
    mayBeEmpty: (row, known) =>
      !["ok", "late"].includes(row.status ?? "") || seatWithdrew("seat")(row, known),
    appliesTo: has.models,
  },
  // Corrections and their checks.
  ...(["kind", "status", "at"] as const).map(
    (column): RequiredField => ({
      item: "every proposed correction and its check result; timeouts",
      source: R33,
      file: "mediations.csv",
      column,
      appliesTo: has.spellCheck,
    }),
  ),
  {
    item: "every proposed correction",
    source: R33,
    file: "mediations.csv",
    column: "proposed",
    emptyWhen: "not a spell-check, the model gave no answer in time, or the sender withdrew",
    mayBeEmpty: (row, known) =>
      row.kind !== "spell-check" ||
      !["applied", "rejected", "unchanged"].includes(row.status ?? "") ||
      seatWithdrew("seat")(row, known),
    appliesTo: has.spellCheck,
  },
  {
    item: "the check result for every proposed correction",
    source: R33,
    file: "mediations.csv",
    column: "checks",
    emptyWhen: "nothing was proposed, or the sender withdrew",
    mayBeEmpty: (row, known) =>
      row.kind !== "spell-check" ||
      !["applied", "rejected"].includes(row.status ?? "") ||
      seatWithdrew("seat")(row, known),
    appliesTo: has.spellCheck,
  },
  {
    item: "latencies",
    source: R37,
    file: "mediations.csv",
    column: "ms",
    emptyWhen: "still pending",
    mayBeEmpty: (row) => row.status === "pending",
    appliesTo: has.spellCheck,
  },
  {
    item: "a message matching the word list is flagged for review",
    source: R33,
    file: "mediations.csv",
    column: "matched",
    emptyWhen: "nothing matched",
    mayBeEmpty: always,
    appliesTo: has.filter,
  },
  {
    item: "a note matching the word list is withheld",
    source: R33,
    file: "held.csv",
    column: "screen",
    emptyWhen: "nothing in the note matched, or the item isn't a note",
    mayBeEmpty: always,
    appliesTo: has.noteFilter,
    rowsOptional: true,
  },
  // Messages, as typed and as delivered.
  {
    item: "every message as typed",
    source: R37,
    file: "messages.csv",
    column: "text",
    emptyWhen: "the sender withdrew, or it's an image or card without words",
    mayBeEmpty: (row, known) =>
      (row.kind ?? "text") !== "text" || seatWithdrew("from_seat")(row, known),
  },
  ...(["sent_at", "from_seat", "chars"] as const).map(
    (column): RequiredField => ({
      item: "characters sent per person per round; the sender",
      source: R37,
      file: "messages.csv",
      column,
    }),
  ),
  {
    item: "the round of every message",
    source: CASE,
    file: "messages.csv",
    column: "stage",
  },
  {
    item: "every message as delivered",
    source: R37,
    file: "shown.csv",
    column: "text",
    emptyWhen: "the sender withdrew, or it's an image or card without words",
    mayBeEmpty: (row, known) =>
      (row.kind ?? "text") !== "text" || known.withdrawnMessages.has(row.message_id ?? ""),
  },
  {
    item: "the label on every message, own and partner's",
    source: R35,
    file: "shown.csv",
    column: "label",
    emptyWhen: "the seat had message labels off, or the channel has no label",
    mayBeEmptyIn: (study) => !labelsAlwaysShown(study),
    appliesTo: has.labels,
  },
  ...(["rule_at", "deliver_at", "released_at"] as const).map(
    (column): RequiredField => ({
      item: "the delay rule, and when each message arrived",
      source: R33,
      file: "shown.csv",
      column,
    }),
  ),
  // Rounds.
  ...(
    [
      "round",
      "map",
      "giver_seat",
      "follower_seat",
      "started_at",
      "ended_at",
      "end_reason",
      "duration_ms",
      "reached",
    ] as const
  ).map(
    (column): RequiredField => ({
      item: "how and when each round ended; roles; map set; whether it reached the goal",
      source: R34,
      file: "rounds.csv",
      column,
      appliesTo: has.rounds,
    }),
  ),
  {
    item: "the state of every round",
    source: R35,
    file: "rounds.csv",
    column: "state",
    appliesTo: has.states,
  },
  {
    item: "route deviation",
    source: R34,
    file: "rounds.csv",
    column: "deviation_pct",
    emptyWhen: "the drawing was empty",
    mayBeEmpty: (row) => row.reached === "false",
    appliesTo: has.rounds,
  },
  {
    item: "the follower's strokes with undos and clears",
    source: R37,
    file: "strokes.csv",
    column: "kind",
    appliesTo: has.rounds,
  },
  {
    item: "the follower's strokes",
    source: R37,
    file: "strokes.csv",
    column: "points",
    emptyWhen: "an undo or a clear, or the follower withdrew",
    mayBeEmpty: (row, known) => row.kind !== "line" || seatWithdrew("seat")(row, known),
    appliesTo: has.rounds,
  },
  // The pair.
  ...(["cell", "levels"] as const).map(
    (column): RequiredField => ({
      item: "the pair's cell and sequence",
      source: R37,
      file: "worlds.csv",
      column,
    }),
  ),
  // The procedure.
  ...(["option", "correct", "state"] as const).map(
    (column): RequiredField => ({
      item: "each comprehension try",
      source: R36,
      file: "checks.csv",
      column,
      appliesTo: has.checks,
      ...(column === "option"
        ? { emptyWhen: "the person withdrew", mayBeEmpty: seatWithdrew("seat") }
        : {}),
    }),
  ),
  {
    item: "a pair flagged after a second wrong answer",
    source: R36,
    file: "worlds.csv",
    column: "check_flag",
    appliesTo: has.checks,
  },
  {
    item: "every answer to every question",
    source: R37,
    file: "answers.csv",
    column: "value",
    emptyWhen: "the person withdrew",
    mayBeEmpty: personWithdrew,
    appliesTo: has.questions,
  },
  {
    item: "notes and requests delivered after the debriefing",
    source: R37,
    file: "held.csv",
    column: "to_seat",
    appliesTo: has.holds,
    rowsOptional: true,
  },
  {
    item: "the option to withdraw",
    source: R36,
    file: "people.csv",
    column: "withdrawn_at",
    emptyWhen: "the person didn't withdraw",
    mayBeEmpty: always,
    appliesTo: has.withdraw,
  },
  {
    item: "each person's id from where they came from, to join to the recruiter's records",
    source: VERDICT,
    file: "people.csv",
    column: "recruit_id",
    emptyWhen: "the row is an AI or a scripted member, or a simulated player",
    mayBeEmpty: (row) => row.kind !== "person" || row.recruited_from === "simulated",
    appliesTo: has.recruits,
  },
  {
    item: "how each person's session ended",
    source: R33,
    file: "people.csv",
    column: "ending",
  },
  {
    item: "bonuses paid after the session",
    source: R36,
    file: "ledger.csv",
    column: "cents",
    appliesTo: has.bonuses,
  },
  {
    item: "one partner's split chosen at random",
    source: R37,
    file: "draws.csv",
    column: "seat",
    appliesTo: has.bonuses,
  },
  {
    item: "reports of a partner",
    source: R33,
    file: "reports.csv",
    column: "text",
    emptyWhen: "the person withdrew",
    mayBeEmpty: personWithdrew,
    rowsOptional: true,
  },
  // A scripted group (the Verdict study). Messages shown and typed, and when, are above. Image
  // opens are `image.opened` events in events.csv: nobody has to open an image, so a run needn't
  // have one, and the list doesn't ask for it.
  ...(["round", "started_at", "ended_at", "end_reason", "duration_ms"] as const).map(
    (column): RequiredField => ({
      item: "time in each round, and its start, for the time to the first message (messages.csv)",
      source: VERDICT,
      file: "rounds.csv",
      column,
      appliesTo: has.scripts,
    }),
  ),
  ...(["kind", "marks"] as const).map(
    (column): RequiredField => ({
      item: "every message shown, as what kind and with what marks",
      source: VERDICT,
      file: "shown.csv",
      column,
      appliesTo: has.scripts,
      ...(column === "marks" ? { emptyWhen: "it has none", mayBeEmpty: always } : {}),
    }),
  ),
  {
    item: "no response in the window",
    source: VERDICT,
    file: "windows.csv",
    column: "outcome",
    appliesTo: has.windows,
  },
  {
    item: "quick-reply taps",
    source: VERDICT,
    file: "windows.csv",
    column: "how",
    emptyWhen: "nothing answered the window",
    mayBeEmpty: (row) => row.outcome === "missed",
    appliesTo: has.windows,
  },
  {
    item: "quick-reply taps",
    source: VERDICT,
    file: "windows.csv",
    column: "quick_key",
    emptyWhen: "the window was answered by typing, or not at all",
    mayBeEmpty: (row) => row.how !== "quick",
    appliesTo: has.windows,
  },
  {
    item: "the time to answer the window",
    source: VERDICT,
    file: "windows.csv",
    column: "answer_ms",
    emptyWhen: "nothing answered the window",
    mayBeEmpty: (row) => row.outcome === "missed",
    appliesTo: has.windows,
  },
  // The Messenger look (step 7b). A member's reaction comes from the script, so a run where
  // members react has some once anyone has sat through their rounds; the person needn't react,
  // forward or open an article.
  ...(["seat", "emoji"] as const).map(
    (column): RequiredField => ({
      item: "reactions to messages, the person's and the members'",
      source: VERDICT,
      file: "reactions.csv",
      column,
      appliesTo: has.reacting,
      // Everyone may have left before the first member reacted.
      mayHaveNoRows: nobodyFinished,
      ...(column === "emoji"
        ? { emptyWhen: "the seat took its reaction back", mayBeEmpty: always }
        : {}),
    }),
  ),
  {
    item: "forward attempts, and to which chats",
    source: VERDICT,
    file: "forwards.csv",
    column: "chats",
    appliesTo: has.messenger,
    rowsOptional: true,
  },
  ...(["opened_at", "closed_at", "furthest"] as const).map(
    (column): RequiredField => ({
      item: "time on each fact-check article, and how far down it was read",
      source: VERDICT,
      file: "articles.csv",
      column,
      appliesTo: has.messenger,
      rowsOptional: true,
      ...(column === "opened_at"
        ? {}
        : {
            emptyWhen: "the person never came back from the article",
            mayBeEmpty: (row: Row) => !row.closed_at,
          }),
    }),
  ),
  {
    item: "connection events",
    source: R37,
    file: "events.csv",
    column: "type",
  },
];

export const MISSING: MissingField[] = [];

/**
 * Connection events are a kind of event, so their file is checked for them by type. Everyone
 * connects; a run where nobody dropped has no `seat.disconnected` before the export.
 */
const CONNECTION_EVENTS = ["seat.connected"];

function knownFrom(files: Map<string, string>): Known {
  const people = readCsv(files.get("people.csv") ?? "");
  const gone = people.filter((row) => row.withdrawn_at);
  const withdrawnSeats = new Set(gone.map((row) => `${row.world_id}:${row.seat}`));
  return {
    withdrawnSeats,
    withdrawnPeople: new Set(gone.map((row) => row.participant_id ?? "")),
    withdrawnWorlds: new Set(gone.map((row) => row.world_id ?? "")),
    withdrawnMessages: new Set(
      readCsv(files.get("messages.csv") ?? "")
        .filter((row) => withdrawnSeats.has(`${row.world_id}:${row.from_seat}`))
        .map((row) => row.message_id ?? ""),
    ),
  };
}

/**
 * What the export is missing, in words: a file with no rows, a column that isn't there, or a value
 * empty where the field says it can't be. `fields` is `REQUIRED_FIELDS`, or a study's part of it
 * (`requiredFor`). Empty when everything is there.
 */
export function unfilled(files: Map<string, string>, fields: RequiredField[]): string[] {
  const known = knownFrom(files);
  const problems: string[] = [];
  const said = new Set<string>();
  const say = (problem: string) => {
    if (!said.has(problem)) problems.push(problem);
    said.add(problem);
  };
  for (const field of fields) {
    const text = files.get(field.file) ?? "";
    const rows = readCsv(text);
    if (rows.length === 0) {
      if (!field.rowsOptional && !field.mayHaveNoRows?.(files)) say(`${field.file}: no rows`);
      continue;
    }
    if (!(field.column in (rows[0] ?? {}))) {
      say(`${field.file} ${field.column}: no such column`);
      continue;
    }
    const empty = rows.filter(
      (row) => !row[field.column] && !(field.mayBeEmpty?.(row, known) ?? false),
    );
    if (empty.length > 0) {
      say(
        `${field.file} ${field.column} is empty in ${empty.length} of ${rows.length} row${rows.length === 1 ? "" : "s"}`,
      );
    }
    if (field.file === "events.csv" && field.column === "type") {
      for (const type of CONNECTION_EVENTS) {
        if (!rows.some((row) => row.type === type)) say(`events.csv has no ${type} event`);
      }
    }
  }
  return problems;
}

/**
 * Whether every seat sees a label on every message: every channel has one, and labels are on for
 * every seat in every cell and every round a level changes. A study that can hide them leaves some
 * deliveries with no label, and the rows don't say which (`shown.csv` has no stage).
 */
function labelsAlwaysShown(study: StudyDefinition): boolean {
  if (
    study.channels.some(
      (channel) => channel.label === null && Object.keys(channel.states).length === 0,
    )
  ) {
    return false;
  }
  const rounds = new Set<number | undefined>([undefined]);
  for (const factor of study.design?.factors ?? []) {
    for (const level of factor.levels) {
      for (const round of Object.keys(level.rounds)) rounds.add(Number(round));
    }
  }
  return cells(study).every((cell) =>
    study.seats.every((seat) =>
      [...rounds].every((round) => resolveFeatures(study, seat.key, cell, round).messageLabels),
    ),
  );
}

/** The fields a run of this study should fill: those for the things it has. */
export function requiredFor(study: StudyDefinition): RequiredField[] {
  return REQUIRED_FIELDS.filter((field) => field.appliesTo?.(study) ?? true).map((field) =>
    field.mayBeEmptyIn?.(study) ? { ...field, mayBeEmpty: () => true } : field,
  );
}

/**
 * Questions people were asked and didn't answer: for everyone, each question that isn't optional,
 * on each questions stage the server recorded them entering. "Every answer to every question"
 * (Report §3.7) is about rows that are there; this is about rows that should be.
 */
export function unanswered(files: Map<string, string>, study: StudyDefinition): string[] {
  // An AI and a scripted member answer nothing. An export from before `kind` has only is_ai.
  const people = readCsv(files.get("people.csv") ?? "").filter(
    (row) => row.is_ai !== "true" && row.kind !== "scripted",
  );
  const answered = new Set(
    readCsv(files.get("answers.csv") ?? "").map(
      (row) => `${row.participant_id}:${row.stage}:${row.question}`,
    ),
  );
  // Stages before the lobby are recorded against the person; those after, against their seat.
  const entered = new Set<string>();
  for (const row of readCsv(files.get("events.csv") ?? "")) {
    if (row.type !== "stage.entered") continue;
    const stage = (JSON.parse(row.payload || "{}") as { stage?: string }).stage ?? "";
    entered.add(`${row.participant_id || `${row.world_id}:${row.seat}`}|${stage}`);
  }
  const missed = new Map<string, number>();
  for (const person of people) {
    for (const stage of study.flow) {
      if (stage.step !== "questions") continue;
      const there =
        entered.has(`${person.participant_id}|${stage.key}`) ||
        entered.has(`${person.world_id}:${person.seat}|${stage.key}`);
      if (!there) continue;
      for (const question of stage.questions) {
        if (question.optional) continue;
        if (answered.has(`${person.participant_id}:${stage.key}:${question.key}`)) continue;
        const what = `${stage.key} ${question.key}`;
        missed.set(what, (missed.get(what) ?? 0) + 1);
      }
    }
  }
  return [...missed].map(
    ([what, n]) =>
      `answers.csv has no answer to ${what} from ${n} ${n === 1 ? "person" : "people"}`,
  );
}
