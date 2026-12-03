import { readFile } from "node:fs/promises";
import path from "node:path";
import { definitionSchema, type PageBlock, type StudyDefinition } from "@eutropia/core";
import { parse } from "yaml";
import { pageBlocks } from "./page.ts";

export type LoadResult = { ok: true; study: StudyDefinition } | { ok: false; problems: string[] };

/**
 * Checks a study that's already in memory, in the shape a version is frozen in. Tests and tools
 * use this to make a study without a folder. Each problem is one plain sentence.
 */
export function parseStudy(raw: unknown): LoadResult {
  const result = definitionSchema.safeParse(raw);
  if (result.success) {
    return { ok: true, study: result.data };
  }
  const problems = result.error.issues.map((issue) => {
    // The field at the top of the file is what a researcher looks for, so it leads.
    const field = issue.path.length > 0 ? issue.path.join(".") : "study.yaml";
    return `${field}: ${issue.message}.`;
  });
  return { ok: false, problems };
}

type Read = { ok: true; text: string } | { ok: false; problem: string };

/** Reads one of a study's own files. A path that leads out of the folder is never opened. */
async function readInside(folder: string, relative: string): Promise<Read> {
  const root = path.resolve(folder);
  const file = path.resolve(root, relative);
  if (!file.startsWith(root + path.sep)) {
    return { ok: false, problem: `${relative} is outside the study's folder.` };
  }
  try {
    return { ok: true, text: await readFile(file, "utf8") };
  } catch {
    return { ok: false, problem: `There's no file ${relative} in the study's folder.` };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads a page file into its blocks. One that's at fault is empty, and its mistake is noted. */
async function readPage(folder: string, file: string, problems: string[]): Promise<PageBlock[]> {
  const read = await readInside(folder, file);
  if (!read.ok) {
    problems.push(read.problem);
    return [];
  }
  const made = pageBlocks(read.text, file);
  if (made.ok) return made.blocks;
  problems.push(...made.problems);
  return [];
}

/** The keys of each channel's states, as the study file writes them. */
type StateKeys = Record<string, string[]>;

/**
 * Swaps a check stage's `check` file name for the question in it: its text, options, answers
 * and tries. One whose file is at fault gets a stand-in that the checks accept, so the mistake is
 * reported once, by name.
 */
async function withCheck(
  folder: string,
  stage: Record<string, unknown>,
  states: StateKeys,
  problems: string[],
): Promise<Record<string, unknown>> {
  const { check, ...rest } = stage;
  if (typeof check !== "string") return stage;
  const channel = typeof stage.channel === "string" ? stage.channel : "";
  const standIn = {
    ...rest,
    text: "placeholder",
    options: [
      { key: "placeholder", text: "placeholder" },
      { key: "other", text: "other" },
    ],
    answers: Object.fromEntries((states[channel] ?? []).map((state) => [state, "placeholder"])),
  };
  const read = await readInside(folder, check);
  if (!read.ok) {
    problems.push(read.problem);
    return standIn;
  }
  try {
    const question: unknown = parse(read.text);
    if (!isRecord(question)) {
      problems.push(`${check} needs a text, options and answers.`);
      return standIn;
    }
    const { text, options, answers, tries } = question;
    return { ...rest, text, options, answers, ...(tries !== undefined && { tries }) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    problems.push(`${check} isn't valid YAML: ${reason}`);
    return standIn;
  }
}

/**
 * Swaps a stage's file names for what the files hold: `page` for its blocks, `questions` for the
 * title and questions, `check` for a check's question. A stage whose file is at fault gets empty
 * content, so the mistake is reported once, by name, and not again as a missing field.
 */
async function withFiles(
  folder: string,
  stage: unknown,
  problems: string[],
  states: StateKeys = {},
): Promise<unknown> {
  if (!isRecord(stage)) return stage;
  if (stage.step === "check") return withCheck(folder, stage, states, problems);
  const { page, questions, ...rest } = stage;
  const filled: Record<string, unknown> = { ...rest };

  if (typeof page === "string") {
    filled.blocks = await readPage(folder, page, problems);
  } else if (page !== undefined) {
    filled.page = page;
  }

  if (typeof questions === "string") {
    filled.title = "Questions";
    filled.questions = [{ key: "placeholder", kind: "text", text: "placeholder" }];
    const read = await readInside(folder, questions);
    if (!read.ok) {
      problems.push(read.problem);
    } else {
      try {
        const set: unknown = parse(read.text);
        if (isRecord(set)) {
          filled.title = set.title;
          filled.questions = set.questions;
        } else {
          problems.push(`${questions} needs a title and a list of questions.`);
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        problems.push(`${questions} isn't valid YAML: ${reason}`);
      }
    }
  } else if (questions !== undefined) {
    filled.questions = questions;
  }
  return filled;
}

/**
 * Swaps a mediator's `list` file name for what's in it. A filter's is plain text, one word or
 * phrase a line, skipping blank lines and lines that start with `#`. A suggestion list is a YAML
 * list of replies.
 */
async function withList(folder: string, mediator: unknown, problems: string[]): Promise<unknown> {
  if (!isRecord(mediator) || typeof mediator.list !== "string") return mediator;
  const file = mediator.list;
  const read = await readInside(folder, file);
  if (!read.ok) {
    problems.push(read.problem);
    return { ...mediator, list: ["placeholder"] };
  }
  if (mediator.kind === "filter") {
    const lines = read.text.split(/\r?\n/).map((line) => line.trim());
    return { ...mediator, list: lines.filter((line) => line !== "" && !line.startsWith("#")) };
  }
  try {
    const list: unknown = parse(read.text);
    if (Array.isArray(list) && list.every((item) => typeof item === "string")) {
      return { ...mediator, list };
    }
    problems.push(`${file} has to be a list of replies, one on each line starting with a dash.`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    problems.push(`${file} isn't valid YAML: ${reason}`);
  }
  return { ...mediator, list: ["placeholder"] };
}

/** Swaps an agent's `persona` file name for the text in it. */
async function withPersona(folder: string, agent: unknown, problems: string[]): Promise<unknown> {
  if (!isRecord(agent) || typeof agent.persona !== "string") return agent;
  const read = await readInside(folder, agent.persona);
  if (!read.ok) {
    problems.push(read.problem);
    return { ...agent, persona: "placeholder" };
  }
  return { ...agent, persona: read.text.trim() };
}

/** A rounds stage's own stages, before some rounds and after each, are read as the flow's are. */
async function withRoundFiles(
  folder: string,
  stage: unknown,
  problems: string[],
  states: StateKeys,
) {
  if (!isRecord(stage) || stage.step !== "rounds") {
    return withFiles(folder, stage, problems, states);
  }
  const filled: Record<string, unknown> = { ...stage };
  if (isRecord(stage.before)) {
    const before: Record<string, unknown> = {};
    for (const [round, stages] of Object.entries(stage.before)) {
      if (!Array.isArray(stages)) {
        before[round] = stages;
        continue;
      }
      const filled: unknown[] = [];
      for (const inner of stages) filled.push(await withFiles(folder, inner, problems, states));
      before[round] = filled;
    }
    filled.before = before;
  }
  if (Array.isArray(stage.after)) {
    const after: unknown[] = [];
    for (const inner of stage.after) {
      after.push(await withFiles(folder, inner, problems, states));
    }
    filled.after = after;
  }
  return filled;
}

/** Swaps a channel's state page file names, `telling` and `announcement`, for their blocks. */
async function withStatePages(
  folder: string,
  channel: unknown,
  problems: string[],
): Promise<unknown> {
  if (!isRecord(channel) || !isRecord(channel.states)) return channel;
  const states: Record<string, unknown> = {};
  for (const [name, state] of Object.entries(channel.states)) {
    if (!isRecord(state)) {
      states[name] = state;
      continue;
    }
    const filled: Record<string, unknown> = { ...state };
    for (const field of ["telling", "announcement"] as const) {
      const file = state[field];
      if (typeof file === "string") filled[field] = await readPage(folder, file, problems);
    }
    states[name] = filled;
  }
  return { ...channel, states };
}

const EMPTY_MAP = { start: [0, 0], landmarks: [] };

/** Swaps a task's map set file names for the maps in them. */
async function withSets(folder: string, task: unknown, problems: string[]): Promise<unknown> {
  if (!isRecord(task) || !isRecord(task.sets)) return task;
  const sets: Record<string, unknown> = {};
  for (const [name, set] of Object.entries(task.sets)) {
    if (typeof set !== "string") {
      sets[name] = set;
      continue;
    }
    // A set whose file is at fault gets an empty map, so the mistake is reported once, by name.
    sets[name] = { giver: { ...EMPTY_MAP, finish: [0, 0], route: [] }, follower: EMPTY_MAP };
    const read = await readInside(folder, set);
    if (!read.ok) {
      problems.push(read.problem);
      continue;
    }
    try {
      sets[name] = parse(read.text);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      problems.push(`${set} isn't valid YAML: ${reason}`);
    }
  }
  return { ...task, sets };
}

/** Reads and checks a study folder. Never throws for a mistake in the study itself. */
export async function loadStudy(folder: string): Promise<LoadResult> {
  let text: string;
  try {
    text = await readFile(path.join(folder, "study.yaml"), "utf8");
  } catch {
    return { ok: false, problems: [`There's no study.yaml in ${folder}.`] };
  }

  let raw: unknown;
  try {
    raw = parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, problems: [`study.yaml isn't valid YAML: ${reason}`] };
  }

  const problems: string[] = [];
  // A check whose file is at fault needs its channel's states for a stand-in.
  const states: StateKeys = {};
  if (isRecord(raw) && Array.isArray(raw.flow)) {
    for (const channel of Array.isArray(raw.channels) ? raw.channels : []) {
      if (isRecord(channel) && typeof channel.key === "string" && isRecord(channel.states)) {
        states[channel.key] = Object.keys(channel.states);
      }
    }
    const flow: unknown[] = [];
    for (const stage of raw.flow) flow.push(await withRoundFiles(folder, stage, problems, states));
    raw = { ...raw, flow };
  }

  // A channel state's telling and announcement are pages of their own.
  if (isRecord(raw) && Array.isArray(raw.channels)) {
    const channels: unknown[] = [];
    for (const channel of raw.channels) {
      channels.push(await withStatePages(folder, channel, problems));
    }
    raw = { ...raw, channels };
  }

  // A task's map sets are files of their own.
  if (isRecord(raw) && isRecord(raw.tasks)) {
    const tasks: Record<string, unknown> = {};
    for (const [name, task] of Object.entries(raw.tasks)) {
      tasks[name] = await withSets(folder, task, problems);
    }
    raw = { ...raw, tasks };
  }

  // An ending's page is read the same way as a stage's.
  if (isRecord(raw) && isRecord(raw.endings)) {
    const endings: Record<string, unknown> = {};
    for (const [ending, page] of Object.entries(raw.endings)) {
      endings[ending] = await withFiles(folder, page, problems);
    }
    raw = { ...raw, endings };
  }

  // A mediator's list can be a file, and an agent's persona a file of text.
  if (isRecord(raw) && Array.isArray(raw.mediators)) {
    const mediators: unknown[] = [];
    for (const mediator of raw.mediators)
      mediators.push(await withList(folder, mediator, problems));
    raw = { ...raw, mediators };
  }
  if (isRecord(raw) && isRecord(raw.agents)) {
    const agents: Record<string, unknown> = {};
    for (const [name, agent] of Object.entries(raw.agents)) {
      agents[name] = await withPersona(folder, agent, problems);
    }
    raw = { ...raw, agents };
  }

  // A file several stages use is named once.
  const named = [...new Set(problems)];
  const checked = parseStudy(raw);
  if (!checked.ok) return { ok: false, problems: [...named, ...checked.problems] };
  return named.length > 0 ? { ok: false, problems: named } : checked;
}
