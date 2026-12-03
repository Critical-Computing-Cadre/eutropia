import { setTimeout as sleep } from "node:timers/promises";
import { startServer } from "@eutropia/api/server";
import { importStudy, launchStudy } from "@eutropia/db";
import { testTeam, withTestDb } from "@eutropia/db/testing";
import { anthropicProvider } from "@eutropia/models";
import { standInServer } from "@eutropia/models/testing";
import { loadStudy } from "@eutropia/study-files";
import { sql } from "drizzle-orm";
import { type LobbyResult, throughLobby } from "./lobby.ts";

export interface ExampleRun {
  /** The example study's folder. */
  folder: string;
  pairs: number;
  seconds: number;
  /** How long the stand-in model takes to answer. */
  modelMs: number;
}

export interface ExampleResult extends LobbyResult {
  modelMs: number;
  copies: number;
  /** How many spell-checks settled each way. */
  spellChecks: Record<string, number>;
  /** The share of spell-checks settled `late`, by the release. */
  lateShare: number | null;
  /** The most spell jobs not yet taken by a copy, at once, and the most not yet finished. */
  spellJobsWaitingMax: number;
  spellJobsOpenMax: number;
  /** How long a release pass took, with `settleLate` in it, over both copies. */
  releasePasses: number;
  releaseP50Ms: number | null;
  releaseP95Ms: number | null;
  releaseMaxMs: number | null;
}

const at = (sorted: number[], fraction: number) =>
  sorted[Math.floor((sorted.length - 1) * fraction)] ?? null;
const rounded = (ms: number | null) => (ms === null ? null : Math.round(ms * 10) / 10);

/** The message the stand-in model was asked about, with its typo corrected. */
function corrected(body: Record<string, unknown>): string {
  const [turn] = (body.messages ?? []) as { content?: unknown }[];
  const text = typeof turn?.content === "string" ? turn.content : "";
  return text.replace("rigth", "right");
}

/**
 * Runs `throughLobby` on this machine: a database of its own, two copies of the server on it with
 * a stand-in model, and the example imported and launched. While it runs, it looks at the spell
 * jobs waiting every 200 ms; after, it counts how the spell-checks settled.
 */
export async function onThisMachine(run: ExampleRun): Promise<ExampleResult> {
  const own = await withTestDb();
  const model = await standInServer();
  model.fallback = (body) => ({
    text: JSON.stringify({ text: corrected(body) }),
    delayMs: run.modelMs,
  });
  const passes: number[] = [];
  const copies = [
    await startServer({
      port: 0,
      databaseUrl: own.url,
      models: { anthropic: anthropicProvider({ apiKey: "stand-in", baseUrl: model.url }) },
      onRelease: (ms) => passes.push(ms),
      // A load run never pays bonuses.
      prolific: null,
    }),
    await startServer({
      port: 0,
      databaseUrl: own.url,
      models: { anthropic: anthropicProvider({ apiKey: "stand-in", baseUrl: model.url }) },
      onRelease: (ms) => passes.push(ms),
      // A load run never pays bonuses.
      prolific: null,
    }),
  ];
  const urls = copies.map((copy) => `http://127.0.0.1:${copy.port}`);

  try {
    const loaded = await loadStudy(run.folder);
    if (!loaded.ok) throw new Error(loaded.problems.join(" "));
    const version = await importStudy(own.db, loaded.study, await testTeam(own.db));
    const launch = await launchStudy(own.db, { ...version, by: "the load tool" });
    if (launch.status !== "launched") throw new Error("The example didn't launch.");

    let waitingMax = 0;
    let openMax = 0;
    let watching = true;
    const watch = (async () => {
      while (watching) {
        const [row] = await own.db.execute<{ waiting: number; open: number }>(sql`
          select count(*) filter (where taken_at is null)::int as waiting, count(*)::int as open
          from model_jobs where kind = 'spell' and done_at is null`);
        waitingMax = Math.max(waitingMax, row?.waiting ?? 0);
        openMax = Math.max(openMax, row?.open ?? 0);
        await sleep(200);
      }
    })();

    const result = await throughLobby({
      urls,
      code: launch.code,
      pairs: run.pairs,
      seconds: run.seconds,
      delay: loaded.study.delay,
    });
    watching = false;
    await watch;

    const settled = await own.db.execute<{ status: string; count: number }>(sql`
      select status, count(*)::int as count from mediations
      where kind = 'spell-check' group by status order by status`);
    const spellChecks = Object.fromEntries(settled.map((row) => [row.status, row.count]));
    const total = settled.reduce((sum, row) => sum + row.count, 0);
    passes.sort((x, y) => x - y);
    return {
      ...result,
      modelMs: run.modelMs,
      copies: copies.length,
      spellChecks,
      lateShare: total === 0 ? null : (spellChecks.late ?? 0) / total,
      spellJobsWaitingMax: waitingMax,
      spellJobsOpenMax: openMax,
      releasePasses: passes.length,
      releaseP50Ms: rounded(at(passes, 0.5)),
      releaseP95Ms: rounded(at(passes, 0.95)),
      releaseMaxMs: rounded(at(passes, 1)),
    };
  } finally {
    for (const copy of copies) await copy.close();
    await model.close();
    await own.close();
  }
}
