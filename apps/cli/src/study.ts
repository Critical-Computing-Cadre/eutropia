import path from "node:path";
import { parseArgs } from "node:util";
import { createDb, createWorld, importStudy, latestVersion } from "@eutropia/db";
import { loadStudy } from "@eutropia/study-files";

const USAGE = `Usage:
  pnpm study validate <folder>     check a study folder
  pnpm study import <folder>       check it, then freeze it as a new version
  pnpm study dev-world <name>      make one world for testing and print a link for each seat
                                   [--base http://localhost:8081]`;

/** Runs one `study` command. Returns the exit code: 0 if it worked, 1 if anything was wrong. */
export async function runStudyCommand(args: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { base: { type: "string", default: "http://localhost:8081" } },
  });
  const [command, target] = positionals;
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
      const { number } = await importStudy(db, loaded.study);
      console.log(`Imported ${loaded.study.name} as version ${number}.`);
      return 0;
    });
  }

  if (command === "dev-world") {
    return withDatabase(async (db) => {
      const version = await latestVersion(db, target);
      if (!version) {
        console.error(`There's no study called ${target}. Import it first.`);
        return 1;
      }
      const world = await createWorld(db, version.versionId);
      console.log(`A world of ${target}, version ${version.number}:`);
      for (const seat of world.seats) {
        console.log(`${seat.role}  ${values.base}/?link=${seat.token}`);
      }
      return 0;
    });
  }

  console.error(USAGE);
  return 1;
}

async function withDatabase(
  run: (db: ReturnType<typeof createDb>["db"]) => Promise<number>,
): Promise<number> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL isn't set. Copy .env.example to .env.");
    return 1;
  }
  const database = createDb(url);
  try {
    return await run(database.db);
  } finally {
    await database.close();
  }
}
