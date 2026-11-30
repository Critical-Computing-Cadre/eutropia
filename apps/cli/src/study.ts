import path from "node:path";
import { parseArgs } from "node:util";
import { findTeam } from "@eutropia/accounts";
import { cellAt, cells } from "@eutropia/core";
import {
  createWorld,
  type Database,
  findVersion,
  importStudy,
  launchStudy,
  readDefinition,
  stopLaunch,
} from "@eutropia/db";
import { loadStudy } from "@eutropia/study-files";
import { withDatabase } from "./database.ts";

const USAGE = `Usage:
  pnpm study validate <folder>          check a study folder
  pnpm study import <folder>            check it, then freeze it as a new version
  pnpm study launch <name> [version]    open it to participants, and print its link
                                        (the newest version, unless you give a number)
  pnpm study stop <name>                stop taking new people. Those already in carry on
  pnpm study dev-world <name>           make one world for testing and print a link for each seat
                                        [--cell <key>]

Options:
  --team <slug>    which team's study. Not needed while there's only one team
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
  if (!command || !target) {
    console.error(USAGE);
    return 1;
  }

  // pnpm runs scripts from the repository root, but INIT_CWD is where the person typed it.
  const from = process.env.INIT_CWD ?? process.cwd();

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
      return 0;
    }
    return withDatabase(async (db) => {
      const team = await teamFor(db, values.team);
      if (!team) return 1;
      const { number } = await importStudy(db, loaded.study, team.id);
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
    return withDatabase(async (db) => {
      const team = await teamFor(db, values.team);
      if (!team) return 1;
      const version = await findVersion(db, team.id, target, number);
      if (!version) return noSuch(target, number);

      const launched = await launchStudy(db, { ...version, by: BY });
      if (launched.status === "already-open") {
        console.error(`${target} is already open, at ${values.base}/?study=${launched.code}`);
        console.error(`Stop it first to launch again: pnpm study stop ${target}`);
        return 1;
      }
      console.log(`${target}, version ${version.number}, is open. Its link:`);
      console.log(`  ${values.base}/?study=${launched.code}`);

      const study = await readDefinition(db, version.versionId);
      const all = cells(study);
      const fill = study.design?.fill ?? { kind: "random" as const };
      console.log("");
      console.log(
        all.length === 1
          ? "One cell: every world is the same."
          : `${all.length} cells, filled ${fill.kind === "blocks" ? `in blocks of ${fill.size}` : "at random"}:`,
      );
      if (all.length > 1) {
        for (const cell of all) console.log(`  ${cell.key}`);
        const count = fill.kind === "blocks" ? fill.size * 2 : RANDOM_PREVIEW;
        console.log("");
        console.log(`The first ${count} worlds will get:`);
        for (let position = 0; position < count; position++) {
          const label = String(position + 1).padStart(String(count).length);
          console.log(`  ${label}  ${cellAt(study, launched.seed, position).key}`);
        }
      }
      return 0;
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

function parse(args: string[]) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      base: { type: "string", default: "http://localhost:8081" },
      team: { type: "string" },
      cell: { type: "string" },
    },
  });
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
