import { type FileHandle, mkdir, open, readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { findTeam } from "@eutropia/accounts";
import {
  cellAt,
  cells,
  ENDINGS,
  endingsOf,
  type StudyDefinition,
  warningsOf,
} from "@eutropia/core";
import {
  askToWithdraw,
  blockIds,
  countBlocked,
  createWorld,
  type Database,
  drawSeed,
  findVersion,
  importStudy,
  isSeed,
  launches,
  launchStudy,
  listReports,
  MAX_SEED,
  NotWithdrawable,
  participants,
  pausePayments,
  payments,
  type RecruitSource,
  readDefinition,
  resumePayments,
  settlePayment,
  stopLaunch,
  studies,
  unblockIds,
} from "@eutropia/db";
import { entryUrl, linkEntryUrl, prolificSetting } from "@eutropia/recruit";
import { streamExport } from "@eutropia/study-export";
import { loadStudy } from "@eutropia/study-files";
import { and, asc, eq, or } from "drizzle-orm";
import { withDatabase } from "./database.ts";
import { runSimulate } from "./simulate.ts";

const USAGE = `Usage:
  pnpm study validate <folder>          check a study folder
  pnpm study import <folder>            check it, then freeze it as a new version
  pnpm study launch <name> [version]    open it to participants, and print its link
                                        (the newest version, unless you give a number)
                                        [--dry-run] (print a seed and its cells, open nothing)
                                        [--seed <n>] (launch with this seed, from a dry run)
  pnpm study stop <name>                stop taking new people. Those already in carry on
  pnpm study dev-world <name>           make one world for testing and print a link for each seat
                                        [--cell <key>]
  pnpm study block <id...>              keep these IDs out: Prolific's, or a panel's with
                                        --source link
                                        [--file <path>] [--study <name>] [--note <text>]
  pnpm study unblock <id...>            take IDs off the list  [--file <path>] [--study <name>]
  pnpm study blocked                    how many IDs are on the list  [--study <name>]
  pnpm study reports <name>             the problems people reported in a study, newest first
  pnpm study export <name>              everything the study recorded, as CSV files and a codebook
                                        [--launch <n>] (only its nth launch) [--out <folder>]
  pnpm study payments pause <launch>    stop paying a launch's bonuses (its code or id). What's
                                        owed waits until they're resumed
  pnpm study payments resume <launch>   pay them again
  pnpm study payment <id> --paid        settle an uncertain payment: Prolific paid it
  pnpm study payment <id> --not-paid    settle an uncertain payment: Prolific didn't pay it, so
                                        the platform will pay it again. Check Prolific first
  pnpm study withdraw <id>              overwrite everything someone wrote, at their request,
                                        once their session is over: their participant id, or
                                        their Prolific ID. It can't be undone
  pnpm study simulate <name> [version]  run simulated people through every cell, in a launch of
                                        its own that pays nobody, and report on each cell
                                        [--worlds <n>] (default one a cell) [--seed <n>]
                                        [--live] (the real models, at their cost) [--out <folder>]

Options:
  --team <slug>    which team's study. Not needed while there's only one team
  --study <name>   for the block commands: one study's list, not the whole team's
  --file <path>    for the block commands: a file of IDs, one on a line
  --source <from>  for the block commands: prolific (the default) or link, a panel's IDs
  --base <url>     where the participant app is served (default http://localhost:8081)`;

/** Who a launch or a stop is recorded as done by, when it's done from here. */
const BY = "command line";

/** How many positions of a launch to print when cells are filled at random. */
const RANDOM_PREVIEW = 16;

/** Runs one `study` command. Returns the exit code: 0 if it worked, 1 if anything was wrong. */
export async function runStudyCommand(args: string[]): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(USAGE);
    return 1;
  }
  const { positionals, values } = parsed;
  const [command, target, extra] = positionals;
  const blocking = command === "block" || command === "unblock" || command === "blocked";
  if (!command || (!target && !blocking)) {
    console.error(USAGE);
    return 1;
  }

  // pnpm runs scripts from the repository root, but INIT_CWD is where the person typed it.
  const from = process.env.INIT_CWD ?? process.cwd();

  if (blocking) {
    return runBlockCommand(command, positionals.slice(1), values, from);
  }
  if (!target) return 1;

  if (command === "validate" || command === "import") {
    const folder = path.resolve(from, target);
    const loaded = await loadStudy(folder);
    if (!loaded.ok) {
      console.error(`${loaded.problems.length} problem(s) in ${folder}:`);
      for (const problem of loaded.problems) console.error(`  ${problem}`);
      return 1;
    }
    if (command === "validate") {
      console.log(`${loaded.study.name} is valid.`);
      for (const warning of warningsOf(loaded.study)) console.log(`Warning: ${warning}`);
      return 0;
    }
    return withDatabase(async (db) => {
      const team = await teamFor(db, values.team);
      if (!team) return 1;
      const { number } = await importStudy(db, loaded.study, team.id, loaded.media);
      console.log(`Imported ${loaded.study.name} as version ${number}, for the team ${team.slug}.`);
      return 0;
    });
  }

  if (command === "launch") {
    const number = extra === undefined ? undefined : Number(extra);
    if (number !== undefined && (!Number.isInteger(number) || number < 1)) {
      console.error(`A version is a whole number from 1 up, not "${extra}".`);
      return 1;
    }
    let seed: number | undefined;
    try {
      seed = seedFrom(values.seed);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
    return withDatabase(async (db) => {
      const team = await teamFor(db, values.team);
      if (!team) return 1;
      const version = await findVersion(db, team.id, target, number);
      if (!version) return noSuch(target, number);

      if (values["dry-run"]) {
        // Nothing is opened: only the seed and the cells it gives are worked out.
        const drawn = seed ?? drawSeed();
        const study = await readDefinition(db, version.versionId);
        console.log(`A dry run of ${target}, version ${version.number}. Nothing has been opened.`);
        console.log(`Seed: ${drawn}`);
        console.log("");
        for (const line of cellLines(study, drawn)) console.log(line);
        console.log("");
        // The version is named, so a version imported in between can't change the list.
        console.log(
          `To launch with this list: pnpm study launch ${target} ${version.number} --seed ${drawn}`,
        );
        return 0;
      }

      const missing = missingKey(await readDefinition(db, version.versionId), process.env);
      if (missing) {
        console.error(missing);
        return 1;
      }
      const launched = await launchStudy(db, { ...version, by: BY, seed });
      if (launched.status === "already-open") {
        console.error(`${target} is already open, at ${values.base}/?study=${launched.code}`);
        console.error(`Stop it first to launch again: pnpm study stop ${target}`);
        return 1;
      }
      console.log(`${target}, version ${version.number}, is open. Its link:`);
      console.log(`  ${values.base}/?study=${launched.code}`);

      const study = await readDefinition(db, version.versionId);
      const recruit = study.recruit;
      if (recruit?.from === "prolific") {
        console.log("");
        console.log("Paste this into Prolific as the study's link:");
        console.log(`  ${entryUrl(`${values.base}/?study=${launched.code}`)}`);
        console.log("");
        console.log("Completion codes to add in Prolific. They're shown only now:");
        for (const ending of ENDINGS) {
          const code = launched.codes[ending];
          if (code) console.log(codeLine(ending, code));
        }
        if (recruit.codes === "one") {
          console.log("  Anyone who ends another way is asked to return their submission.");
        }
        console.log("");
        console.log("Set Prolific's device filter to desktop.");
      }
      if (recruit?.from === "link") {
        console.log("");
        console.log(
          "Give the panel this as the study's link, with its own id placeholder after id=:",
        );
        console.log(`  ${linkEntryUrl(`${values.base}/?study=${launched.code}`)}`);
        console.log("");
        console.log("Set these return links up in the panel:");
        for (const ending of endingsOf(study)) {
          console.log(returnLine(ending, recruit.links[ending]));
        }
      }
      console.log("");
      console.log(`Seed: ${launched.seed}`);
      console.log("");
      for (const line of cellLines(study, launched.seed)) console.log(line);
      return 0;
    });
  }

  if (command === "simulate") {
    const number = extra === undefined ? undefined : Number(extra);
    if (number !== undefined && (!Number.isInteger(number) || number < 1)) {
      console.error(`A version is a whole number from 1 up, not "${extra}".`);
      return 1;
    }
    const databaseUrl = process.env.DATABASE_URL ?? "";
    return withDatabase(async (db) => {
      const team = await teamFor(db, values.team);
      if (!team) return 1;
      return runSimulate(db, {
        databaseUrl,
        teamId: team.id,
        study: target,
        version: number,
        worlds: values.worlds,
        seed: values.seed,
        live: values.live,
        out: path.resolve(from, values.out ?? "."),
      });
    });
  }

  if (command === "stop") {
    return withDatabase(async (db) => {
      const team = await teamFor(db, values.team);
      if (!team) return 1;
      const version = await findVersion(db, team.id, target);
      if (!version) return noSuch(target);
      const stopped = await stopLaunch(db, version.studyId, BY);
      if (stopped.status === "not-open") {
        console.error(`${target} isn't open.`);
        return 1;
      }
      console.log(`${target} has stopped taking new people. Those already in can finish.`);
      return 0;
    });
  }

  if (command === "export") {
    return withDatabase(async (db) => {
      const team = await teamFor(db, values.team);
      if (!team) return 1;
      const version = await findVersion(db, team.id, target);
      if (!version) return noSuch(target);
      let launchId: string | undefined;
      if (values.launch) {
        const all = await db
          .select({ id: launches.id })
          .from(launches)
          .where(eq(launches.studyId, version.studyId))
          .orderBy(asc(launches.openedAt));
        const number = Number(values.launch);
        launchId = all[number - 1]?.id;
        if (!Number.isInteger(number) || !launchId) {
          console.error(
            `${target} has ${all.length} launch(es). Say which with --launch 1 to ${all.length}.`,
          );
          return 1;
        }
      }
      const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
      const folder = path.resolve(from, values.out ?? path.join("exports", `${target}-${stamp}`));
      await mkdir(folder, { recursive: true });
      // Each file is written as it comes, so a study of any size never has to fit in memory.
      let file = null as { name: string; handle: FileHandle } | null;
      try {
        for await (const piece of streamExport(db, version.studyId, { launchId, by: BY })) {
          if (file?.name !== piece.file) {
            await file?.handle.close();
            file = { name: piece.file, handle: await open(path.join(folder, piece.file), "w") };
          }
          await file.handle.write(piece.text);
        }
      } finally {
        await file?.handle.close();
      }
      console.log(`Exported ${target} to ${folder}`);
      console.log("It holds people's words. Keep it where your IRB says data goes.");
      return 0;
    });
  }

  if (command === "reports") {
    return withDatabase(async (db) => {
      const team = await teamFor(db, values.team);
      if (!team) return 1;
      const version = await findVersion(db, team.id, target);
      if (!version) return noSuch(target);
      const all = await listReports(db, version.studyId);
      if (all.length === 0) console.log(`Nobody has reported a problem in ${target}.`);
      for (const report of all) console.log(reportLine(report));
      return 0;
    });
  }

  if (command === "payments") {
    if ((target !== "pause" && target !== "resume") || !extra) {
      console.error("Say pause or resume, and the launch: pnpm study payments pause <launch>");
      return 1;
    }
    return withDatabase(async (db) => {
      const team = await teamFor(db, values.team);
      if (!team) return 1;
      const launch = await launchOfTeam(db, team.id, extra);
      if (!launch) {
        console.error(`There's no launch ${extra} in ${team.slug}. Give its code or its id.`);
        return 1;
      }
      const name = `${launch.study}'s launch ${launch.code}`;
      if (target === "pause") {
        const paused = await pausePayments(db, launch.id, BY);
        console.log(
          paused === "paused"
            ? `Payments are paused for ${name}. What's owed waits until you resume them.`
            : `Payments were already paused for ${name}. Nothing changed.`,
        );
        return 0;
      }
      const resumed = await resumePayments(db, launch.id, BY);
      console.log(
        resumed === "resumed"
          ? `Payments are resumed for ${name}. What's owed is paid in the next few seconds.`
          : `${name} isn't paused. Nothing changed.`,
      );
      return 0;
    });
  }

  if (command === "payment") {
    if (Boolean(values.paid) === Boolean(values["not-paid"])) {
      console.error("Say what Prolific shows: --paid or --not-paid.");
      return 1;
    }
    const as = values.paid ? "paid" : "not-paid";
    return withDatabase(async (db) => {
      const team = await teamFor(db, values.team);
      if (!team) return 1;
      if (!(await paymentOfTeam(db, team.id, target))) {
        console.error(`There's no payment ${target} in ${team.slug}.`);
        return 1;
      }
      try {
        const settled = await settlePayment(db, target, as, BY);
        const dollars = `$${(settled.amountCents / 100).toFixed(2)}`;
        if (as === "paid") {
          console.log(`Payment ${settled.id} is settled as paid. ${dollars} was paid.`);
          return 0;
        }
        console.log(`Payment ${settled.id} is settled as not paid.`);
        console.log(
          `Its ledger rows are free again, so the platform will pay this bonus again (${dollars}) on a later try.`,
        );
        console.log(
          "Only do this when you're sure Prolific didn't pay it: otherwise the pair is paid twice.",
        );
        return 0;
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        return 1;
      }
    });
  }

  if (command === "withdraw") {
    return withDatabase(async (db) => {
      const team = await teamFor(db, values.team);
      if (!team) return 1;
      const found = await peopleOfTeam(db, team.id, target);
      if (found.length === 0) {
        console.error(`There's nobody ${target} in ${team.slug}'s studies.`);
        return 1;
      }
      if (found.length > 1) {
        console.error(`${target} took part more than once. Withdraw each by their participant id:`);
        for (const person of found) console.error(`  ${person.id}  ${person.study}`);
        return 1;
      }
      const [person] = found;
      if (!person) return 1;
      try {
        const asked = await askToWithdraw(db, { participantId: person.id, by: BY });
        console.log(
          asked
            ? `${person.id} (${person.study}) is withdrawn. What they wrote is overwritten within a minute, once any bonus it decides is worked out.`
            : `${person.id} (${person.study}) was already withdrawn.`,
        );
        return 0;
      } catch (error) {
        if (!(error instanceof NotWithdrawable)) throw error;
        console.error(error.message);
        return 1;
      }
    });
  }

  if (command === "dev-world") {
    return withDatabase(async (db) => {
      const team = await teamFor(db, values.team);
      if (!team) return 1;
      const version = await findVersion(db, team.id, target);
      if (!version) return noSuch(target);

      const study = await readDefinition(db, version.versionId);
      const all = cells(study);
      const cell = values.cell ? all.find((known) => known.key === values.cell) : all[0];
      if (!cell) {
        console.error(`${target} has no cell called ${values.cell}. Its cells:`);
        for (const known of all) console.error(`  ${known.key}`);
        return 1;
      }
      const world = await createWorld(db, version.versionId, { cell });
      console.log(`A world of ${target}, version ${version.number}, in the cell ${cell.key}:`);
      for (const seat of world.seats) {
        console.log(`${seat.key}  ${values.base}/?link=${seat.token}`);
      }
      return 0;
    });
  }

  console.error(USAGE);
  return 1;
}

/**
 * What a launch with this seed will give its worlds: the study's cells, then the cell of each of
 * the first worlds, two blocks of them (or 16 when cells are drawn at random). A world made to
 * replace an incomplete one takes no place in this list. The same seed always gives the same
 * lines, so a dry run and the launch with its seed print the same thing.
 */
export function cellLines(study: StudyDefinition, seed: number): string[] {
  const all = cells(study);
  const fill = study.design?.fill ?? { kind: "random" as const };
  if (all.length === 1) return ["One cell: every world is the same."];
  const lines = [
    `${all.length} cells, filled ${fill.kind === "blocks" ? `in blocks of ${fill.size}` : "at random"}:`,
    ...all.map((cell) => `  ${cell.key}`),
  ];
  const count = fill.kind === "blocks" ? fill.size * 2 : RANDOM_PREVIEW;
  lines.push("", `The first ${count} worlds will get:`);
  for (let position = 0; position < count; position++) {
    const label = String(position + 1).padStart(String(count).length);
    lines.push(`  ${label}  ${cellAt(study, seed, position).key}`);
  }
  return lines;
}

/** The seed given with `--seed`, checked, or undefined when none was given. */
export function seedFrom(given: string | undefined): number | undefined {
  if (given === undefined) return undefined;
  // Digits only: Number() would also take "1e3", "0x10" and " 7 ".
  const seed = /^\d+$/.test(given) ? Number(given) : Number.NaN;
  if (!isSeed(seed)) {
    throw new Error(`A seed is a whole number from 0 to ${MAX_SEED}, not "${given}".`);
  }
  return seed;
}

/**
 * Why a study can't be launched here, or null if it can: it calls Anthropic's models and there's
 * no key to call them with, or it pays bonuses and there's no Prolific token. The server reads the same `.env`.
 */
export function missingKey(
  study: {
    models: Record<string, { provider: "anthropic" | "openai" }>;
    bonuses?: unknown;
  },
  env: Record<string, string | undefined>,
): string | null {
  const callsAnthropic = Object.values(study.models).some(
    (model) => model.provider === "anthropic",
  );
  if (callsAnthropic && !env.ANTHROPIC_API_KEY) {
    return "This study calls Anthropic's models, and there's no ANTHROPIC_API_KEY. Put it in .env first.";
  }
  if (study.bonuses && !env.PROLIFIC_TOKEN) {
    return "This study pays bonuses through Prolific, and there's no PROLIFIC_TOKEN. Put it in .env first.";
  }
  return null;
}

/**
 * One ending's return link, for a study that recruits by a panel's link (ADR 40). A study allows
 * http only to this computer, for tests, so an http link is flagged.
 */
export function returnLine(ending: (typeof ENDINGS)[number], link: string | undefined): string {
  const width = Math.max(...ENDINGS.map((name) => name.length)) + 2;
  if (!link) return `  ${ending.padEnd(width)}(none: they see the ending page only)`;
  const local = new URL(link).protocol === "http:";
  return `  ${ending.padEnd(width)}${link}${local ? "  (this computer only: a panel can't reach it)" : ""}`;
}

/** One line of the completion codes: the ending, its code, and what to set in Prolific. */
export function codeLine(ending: (typeof ENDINGS)[number], code: string): string {
  const width = Math.max(...ENDINGS.map((name) => name.length)) + 2;
  return `  ${ending.padEnd(width)}${code}  ${prolificSetting(ending)}`;
}

/** One reported problem on one line: when, who, where they were, and what they wrote. */
export function reportLine(report: {
  at: Date;
  externalId: string | null;
  participantId: string;
  seat: string | null;
  stageKey: string | null;
  text: string;
}): string {
  const who = report.externalId ?? `participant ${report.participantId}`;
  const where = `${report.stageKey ?? "no stage"}${report.seat ? `, seat ${report.seat}` : ""}`;
  // On one line, whatever they typed.
  const words = report.text.replaceAll(/\s+/g, " ").trim() || "(no words)";
  return `${report.at.toISOString()}  ${who}  (${where})  ${words}`;
}

/**
 * The ids in a file: one on a line, with blank lines and lines that start with # left out.
 * A file that isn't there is an error, so a mistyped name is never taken for an id.
 */
export async function idsFromFile(file: string, from: string): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(path.resolve(from, file), "utf8");
  } catch {
    throw new Error(`There's no file ${file}.`);
  }
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/**
 * The source a block command is about: what `--source` says, or else the named study's own
 * source, or else Prolific. Null for a source that isn't one.
 */
function sourceOf(given: string | undefined, studys?: RecruitSource): RecruitSource | null {
  const source = given ?? studys ?? "prolific";
  return source === "prolific" || source === "link" ? source : null;
}

const KIND: Record<RecruitSource, string> = { prolific: "Prolific IDs", link: "panel IDs" };

async function runBlockCommand(
  command: "block" | "unblock" | "blocked",
  given: string[],
  values: ReturnType<typeof parse>["values"],
  from: string,
): Promise<number> {
  return withDatabase(async (db) => {
    const team = await teamFor(db, values.team);
    if (!team) return 1;
    let studyId: string | undefined;
    // A study named without --source is blocked for in its own source, so a panel's study
    // isn't given a Prolific list it never reads.
    let studys: RecruitSource | undefined;
    if (values.study) {
      const version = await findVersion(db, team.id, values.study);
      if (!version) return noSuch(values.study);
      studyId = version.studyId;
      studys = (await readDefinition(db, version.versionId)).recruit?.from;
    }
    const source = sourceOf(values.source, studys);
    if (!source) {
      console.error("--source must be prolific or link");
      return 1;
    }
    const scope = { teamId: team.id, studyId, source };
    const where = values.study ? `the study ${values.study}` : `every study of ${team.slug}`;

    if (command === "blocked") {
      const count = await countBlocked(db, team.id, studyId, source);
      console.log(`${count} ${KIND[source]} are kept out of ${where}.`);
      return 0;
    }
    try {
      const ids = [...given, ...(values.file ? await idsFromFile(values.file, from) : [])];
      if (ids.length === 0) {
        console.error("Give the IDs, or a file of them with --file.");
        return 1;
      }
      if (command === "unblock") {
        const removed = await unblockIds(db, { ...scope, ids });
        console.log(`${removed} ${KIND[source]} removed from the list for ${where}.`);
        return 0;
      }
      const { added, already } = await blockIds(db, { ...scope, ids, note: values.note });
      console.log(
        `${added} ${KIND[source]} added, kept out of ${where}. ${already} were already on the list.`,
      );
      return 0;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
  });
}

function parse(args: string[]) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      base: { type: "string", default: "http://localhost:8081" },
      team: { type: "string" },
      study: { type: "string" },
      source: { type: "string" },
      note: { type: "string" },
      file: { type: "string" },
      launch: { type: "string" },
      out: { type: "string" },
      cell: { type: "string" },
      seed: { type: "string" },
      "dry-run": { type: "boolean" },
      paid: { type: "boolean" },
      "not-paid": { type: "boolean" },
      worlds: { type: "string" },
      live: { type: "boolean" },
    },
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A launch of one of the team's studies, by its code or its id, or null. */
async function launchOfTeam(db: Database, teamId: string, given: string) {
  const [found] = await db
    .select({ id: launches.id, code: launches.code, study: studies.name })
    .from(launches)
    .innerJoin(studies, eq(studies.id, launches.studyId))
    .where(
      and(
        eq(studies.teamId, teamId),
        UUID.test(given)
          ? or(eq(launches.id, given), eq(launches.code, given))
          : eq(launches.code, given),
      ),
    );
  return found ?? null;
}

/** Whether a payment is in one of the team's launches. */
async function paymentOfTeam(db: Database, teamId: string, paymentId: string): Promise<boolean> {
  if (!UUID.test(paymentId)) return false;
  const [found] = await db
    .select({ id: payments.id })
    .from(payments)
    .innerJoin(launches, eq(launches.id, payments.launchId))
    .innerJoin(studies, eq(studies.id, launches.studyId))
    .where(and(eq(payments.id, paymentId), eq(studies.teamId, teamId)));
  return Boolean(found);
}

/** The people of the team's studies with this participant id, or this Prolific ID. */
async function peopleOfTeam(db: Database, teamId: string, given: string) {
  return db
    .select({ id: participants.id, study: studies.name })
    .from(participants)
    .innerJoin(launches, eq(launches.id, participants.launchId))
    .innerJoin(studies, eq(studies.id, launches.studyId))
    .where(
      and(
        eq(studies.teamId, teamId),
        UUID.test(given) ? eq(participants.id, given) : eq(participants.externalId, given),
      ),
    )
    .orderBy(asc(participants.createdAt));
}

/** The team a command is for, or null after saying why there isn't one. */
async function teamFor(db: Database, slug?: string): Promise<{ id: string; slug: string } | null> {
  const team = await findTeam(db, slug);
  if (team === "several") {
    console.error("There's more than one team. Say which with --team.");
    return null;
  }
  if (team === "none") {
    console.error(
      slug
        ? `There's no team with the slug ${slug}.`
        : 'There are no teams yet. Make one first: pnpm admin setup "<team name>" <slug> <email> "<your name>"',
    );
    return null;
  }
  return team;
}

function noSuch(name: string, number?: number): number {
  console.error(
    number === undefined
      ? `There's no study called ${name}. Import it first.`
      : `${name} has no version ${number}.`,
  );
  return 1;
}
