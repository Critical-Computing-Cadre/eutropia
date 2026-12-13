import { access, constants, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { reportText, SimulationRefused, simulate } from "@eutropia/api/simulate";
import { type Database, findVersion } from "@eutropia/db";

export interface SimulateArgs {
  databaseUrl: string;
  teamId: string;
  study: string;
  version?: number | undefined;
  worlds?: string | undefined;
  seed?: string | undefined;
  live?: boolean | undefined;
  /** The folder the report is written to. */
  out: string;
}

/** A whole number from 1 up, or null. */
function counting(text: string): number | null {
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

/**
 * `pnpm study simulate`: runs simulated people through every cell of a study, prints the report and
 * writes it as simulate-report.md. Returns 0 if every cell passed, 1 if not (ADR 35).
 */
export async function runSimulate(db: Database, args: SimulateArgs): Promise<number> {
  const worlds = args.worlds === undefined ? undefined : counting(args.worlds);
  if (worlds === null) {
    console.error(`--worlds is a whole number from 1 up, not "${args.worlds}".`);
    return 1;
  }
  const seed = args.seed === undefined ? undefined : Number(args.seed);
  if (seed !== undefined && !Number.isInteger(seed)) {
    console.error(`--seed is a whole number, not "${args.seed}".`);
    return 1;
  }
  const version = await findVersion(db, args.teamId, args.study, args.version);
  if (!version) {
    console.error(
      `There's no study ${args.study}${args.version ? ` version ${args.version}` : ""}.`,
    );
    return 1;
  }
  if (args.live) {
    console.log(
      "Live: the study's real models answer, and what they cost counts against its limit.",
    );
  }
  // Ctrl-C, or staging stopping the task, ends the run as running out of time does: the players
  // stop, and the launch is closed, so the study can still be launched for real.
  const stop = new AbortController();
  const onSignal = () => {
    console.error("Stopping the simulation and closing its launch…");
    stop.abort();
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    // Before the run, so a folder that can't be made is said at once, not minutes later.
    await mkdir(args.out, { recursive: true });
    try {
      await access(args.out, constants.W_OK);
    } catch {
      console.error(
        `Simulating ${args.study}: can't write the report to ${args.out}. Name another folder with --out.`,
      );
      return 1;
    }
    const simulated = await simulate({
      signal: stop.signal,
      databaseUrl: args.databaseUrl,
      studyId: version.studyId,
      versionId: version.versionId,
      ...(worlds !== undefined ? { worlds } : {}),
      ...(seed !== undefined ? { seed } : {}),
      live: args.live ?? false,
    });
    const text = reportText(simulated);
    const file = path.join(args.out, "simulate-report.md");
    // Printed first, so the report is in the log even if writing it fails.
    console.log(text);
    await writeFile(file, text);
    console.log(`Written to ${file}. The run's data is in its own launch, left out of exports`);
    console.log(`unless it's named: pnpm study export ${args.study} --launch <n>.`);
    return simulated.ok ? 0 : 1;
  } catch (error) {
    if (error instanceof SimulationRefused) {
      console.error(error.message);
      return 1;
    }
    throw error;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}
