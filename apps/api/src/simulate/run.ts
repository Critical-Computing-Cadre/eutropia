import { cells, createRandom, type StudyDefinition, stateAhead } from "@eutropia/core";
import {
  createDb,
  hashToken,
  launches,
  launchStudy,
  participants,
  readDefinition,
  seats,
  sessions,
  stopLaunch,
  worlds,
} from "@eutropia/db";
import { anthropicProvider } from "@eutropia/models";
import { type StandIn, standInServer } from "@eutropia/models/testing";
import { exportStudy, readCsv, requiredFor, unanswered, unfilled } from "@eutropia/study-export";
import { and, eq, isNull, sql } from "drizzle-orm";
import { startServer } from "../server.ts";
import {
  connectWithSession,
  type EnteredBody,
  enterByStudy,
  type TestClient,
} from "../test-client.ts";
import { type Played, playSession } from "./player.ts";

/** Who a simulation's launch is opened and stopped by. */
const BY = "study simulate";

export interface SimulateOptions {
  databaseUrl: string;
  studyId: string;
  versionId: string;
  /** How many worlds. By default, one for each cell of the design. */
  worlds?: number;
  seed?: number;
  /** Use the study's real models, and spend against its limit. Off: a free stand-in. */
  live?: boolean;
  /** How long the whole run may take. */
  withinMs?: number;
  /** How long a follower waits for directions before drawing. */
  listenMs?: number;
  /** Ends the run early, as running out of time does, so its launch is still closed. */
  signal?: AbortSignal;
}

/** How one round of one world went. */
export interface RoundSeen {
  stage: string;
  ended: string;
  reached: string;
  deviationPct: string;
  /**
   * How the person met a scripted member's question in the round: `answered by quick reply`,
   * `answered by typing`, or `missed`. Empty in a round with no question.
   */
  window: string;
}

/** What happened in one world. */
export interface WorldSeen {
  worldId: string;
  cell: string;
  /** The stages a person in it never reached, as `seat: stage`. */
  missed: string[];
  rounds: RoundSeen[];
  endings: string[];
  flagged: boolean;
  /** Whether the player who misses every check is in this world, so it should be flagged. */
  shouldBeFlagged: boolean;
  /** Whether the player who stays silent is in this world, so it should miss every window. */
  shouldMiss: boolean;
  withdrew: number;
  /**
   * What its person did in the Messenger look, from the export: reactions (each row, changes
   * included), messages quoting another, forwards, and article pages opened.
   */
  acted: { reactions: number; replies: number; forwards: number; articles: number };
  problems: string[];
}

export interface CellSeen {
  cell: string;
  worlds: WorldSeen[];
  ok: boolean;
}

export interface Simulated {
  launchId: string;
  seed: number;
  cells: CellSeen[];
  /** Cells of the design no world was in. */
  unrun: string[];
  /** People who never got a seat, with the last stage the server recorded them entering. */
  unseated: string[];
  /** Fields the analysis needs that the run's export left empty (`REQUIRED_FIELDS`). */
  unfilled: string[];
  ok: boolean;
}

/**
 * A stand-in for the model providers: free and quick. A spell-check gets its message back
 * unchanged; suggested replies get three; anything else, a line of text.
 */
/** No tokens, so the stand-in's calls cost nothing against the study's limit. */
const FREE = { input: 0, output: 0 };

async function standInModels(): Promise<StandIn> {
  const model = await standInServer();
  model.fallback = (body) => {
    const asked = JSON.stringify(body);
    if (asked.includes('"replies"')) {
      return { text: JSON.stringify({ replies: ["Yes", "No", "Not sure"] }), ...FREE };
    }
    const typed = String(
      (body.messages as { content: unknown }[] | undefined)?.at(-1)?.content ?? "",
    );
    if (/spelling/i.test(asked)) return { text: JSON.stringify({ text: typed }), ...FREE };
    return { text: "A simulated reply.", ...FREE };
  };
  return model;
}

/** How many people a world of the study needs: its seats that no AI is given and no script plays. */
function peopleIn(study: StudyDefinition): number {
  return study.seats.filter(
    (seat) => !("agent" in seat && seat.agent) && !("scripted" in seat && seat.scripted),
  ).length;
}

/**
 * Runs simulated people through a study, in a launch of its own marked as simulated, and reports
 * on each cell of its design: did everyone reach every stage, did every round end, how it scored,
 * and anything the server refused. The players connect as people do, through the same API. A
 * study with a launch open is refused: only one launch can be open, and the real one comes first.
 */
export async function simulate(options: SimulateOptions): Promise<Simulated> {
  const db = createDb(options.databaseUrl);
  const model = options.live ? null : await standInModels();
  const clients: TestClient[] = [];
  let server: { port: number; close(): Promise<void> } | null = null;
  let open: string | null = null;
  try {
    const [already] = await db.db
      .select({ code: launches.code, simulated: launches.simulated })
      .from(launches)
      .where(and(eq(launches.studyId, options.studyId), isNull(launches.closedAt)));
    if (already) {
      throw new SimulationRefused(
        already.simulated
          ? `A simulation of this study is already running (launch ${already.code}).`
          : `The study has a launch open (${already.code}). Stop it first, or simulate another copy.`,
      );
    }
    const study = await readDefinition(db.db, options.versionId);
    const seed = options.seed ?? Math.floor(Math.random() * 1_000_000);
    const random = createRandom(seed);
    const worlds = options.worlds ?? cells(study).length;
    const people = worlds * peopleIn(study);

    const launched = await launchStudy(db.db, {
      studyId: options.studyId,
      versionId: options.versionId,
      by: BY,
      seed: Math.floor(random() * 1_000_000),
      simulated: true,
    });
    if (launched.status !== "launched") {
      throw new SimulationRefused(`The study has a launch open (${launched.code}).`);
    }
    open = launched.launchId;
    server = await startServer({
      port: 0,
      databaseUrl: options.databaseUrl,
      secureCookies: false,
      // Nobody in a simulated launch is ever paid, and no copy here should try.
      prolific: null,
      // This launch's model work and no other's: other copies may share the database, and their
      // people mustn't be answered by the stand-in.
      onlyLaunch: launched.launchId,
      ...(model
        ? { models: { anthropic: anthropicProvider({ apiKey: "stand-in", baseUrl: model.url }) } }
        : {}),
    });
    const url = `http://127.0.0.1:${server.port}`;

    const ids: string[] = [];
    for (let i = 0; i < people; i++) {
      const entered = await enterByStudy(url, launched.code);
      if (entered.status !== 200) {
        throw new Error(`A simulated player was refused entry (${entered.status}).`);
      }
      const session = (entered.body as EnteredBody).session;
      const [who] = await db.db
        .select({ id: sessions.participantId })
        .from(sessions)
        .where(eq(sessions.tokenHash, hashToken(session)));
      if (!who) throw new Error("A simulated player's session wasn't found.");
      ids.push(who.id);
      clients.push(await connectWithSession(url, session));
    }
    const withdrawing = study.flow.some((stage) => stage.step === "withdraw");
    const played: Played[] = await Promise.all(
      clients.map((client, i) =>
        playSession(
          client,
          {
            seed: Math.floor(random() * 1_000_000),
            // One person misses every check, so a flagged pair is in the report; another
            // withdraws, if the study offers it.
            missChecks: i === 0,
            // The same person stays silent when a member asks them something, so a missed
            // window is in the report too.
            silent: i === 0,
            rightOption: (stage) => rightOption(db.db, study, ids[i] ?? "", stage),
            withdraw: withdrawing && i === 1,
            ...(options.listenMs !== undefined ? { listenMs: options.listenMs } : {}),
            ...(options.signal ? { signal: options.signal } : {}),
          },
          options.withinMs ?? 15 * 60_000,
        ),
      ),
    );
    await stopLaunch(db.db, options.studyId, BY, launched.launchId);
    open = null;
    // A withdrawal is overwritten on a later beat. Give it a moment.
    if (played.some((one) => one.withdrew)) await new Promise((r) => setTimeout(r, 2000));
    return await report(db.db, study, options.studyId, launched.launchId, seed, ids, played);
  } finally {
    for (const client of clients) client.close();
    await server?.close().catch(() => {});
    await model?.close().catch(() => {});
    if (open) {
      try {
        // A run that fails partway still closes its own launch, or the study couldn't be launched
        // for real. Its model work left undone is closed too: no other copy will ever take it.
        await stopLaunch(db.db, options.studyId, BY, open);
        await db.db.execute(sql`
          update model_jobs j set done_at = clock_timestamp()
          from seats s join worlds w on w.id = s.world_id
          where s.id = j.seat_id and w.launch_id = ${open} and j.done_at is null`);
      } catch (error) {
        console.error(`The simulated launch ${open} couldn't be closed: ${String(error)}`);
      }
    }
    await db.close();
  }
}

/**
 * The right option at a check for a person, from their world's cell: what the page before it told
 * them. The simulator reads it from the study, as an attentive person would from the page.
 */
async function rightOption(
  db: ReturnType<typeof createDb>["db"],
  study: StudyDefinition,
  participantId: string,
  stageKey: string,
): Promise<string | null> {
  const stage = study.flow.find((candidate) => candidate.key === stageKey);
  if (stage?.step !== "check") return null;
  const [world] = await db
    .select({ key: worlds.cellKey, levels: worlds.cell })
    .from(participants)
    .innerJoin(seats, eq(seats.id, participants.seatId))
    .innerJoin(worlds, eq(worlds.id, seats.worldId))
    .where(eq(participants.id, participantId));
  if (!world) return null;
  const state = stateAhead(study, world, stageKey, stage.channel);
  return state === null ? null : (stage.answers[state] ?? null);
}

/** A simulation that can't run, for a reason the researcher can fix. */
export class SimulationRefused extends Error {}

async function report(
  db: ReturnType<typeof createDb>["db"],
  study: StudyDefinition,
  studyId: string,
  launchId: string,
  seed: number,
  ids: string[],
  played: Played[],
): Promise<Simulated> {
  const files = await exportStudy(db, studyId, { launchId, by: BY });
  const csv = (name: string) => readCsv(files.get(name) ?? "");
  // The people, not the AI's seats or the scripted members.
  const people = csv("people.csv").filter((row) => row.is_ai !== "true" && row.kind !== "scripted");
  // A check a seat's cell doesn't ask about is passed by the server, unseen, and logged.
  const skipped = new Set(
    csv("events.csv")
      .filter((row) => row.type === "check.skipped")
      .map(
        (row) =>
          `${row.world_id}:${row.seat}:${(JSON.parse(row.payload || "{}") as { stage?: string }).stage}`,
      ),
  );
  // What the server recorded each person entering, not what the player thinks it saw. Stages
  // before the lobby are recorded against the person; those after, against their seat.
  const entered = new Map<string, Set<string>>();
  for (const row of csv("events.csv")) {
    if (row.type !== "stage.entered") continue;
    const stage = (JSON.parse(row.payload || "{}") as { stage?: string }).stage ?? "";
    const who = row.participant_id || `${row.world_id}:${row.seat}`;
    entered.set(who, (entered.get(who) ?? new Set()).add(stage));
  }
  const allStages = study.flow.map((stage) => stage.key);
  const byWorld = new Map<string, WorldSeen>();
  for (const row of csv("worlds.csv")) {
    byWorld.set(row.world_id ?? "", {
      worldId: row.world_id ?? "",
      cell: row.cell ?? "",
      missed: [],
      rounds: [],
      endings: [],
      flagged: row.check_flag === "true",
      shouldBeFlagged: false,
      shouldMiss: false,
      withdrew: 0,
      acted: { reactions: 0, replies: 0, forwards: 0, articles: 0 },
      problems: [],
    });
  }
  const unseated: string[] = [];
  for (const person of people) {
    const world = byWorld.get(person.world_id ?? "");
    const one = played[ids.indexOf(person.participant_id ?? "")];
    if (!one) {
      // Nobody but the simulator's players should be in its launch.
      world?.problems.push(`${person.seat}: someone the simulator didn't send`);
      continue;
    }
    if (!world) {
      const last = [...(entered.get(person.participant_id ?? "") ?? [])].at(-1) ?? "nothing";
      unseated.push(`${person.participant_id}, last at ${last}`);
      continue;
    }
    world.endings.push(person.ending || "none");
    if (person.participant_id === ids[0]) {
      // Flagged only where there's a check to miss, and silent only where there's a window.
      world.shouldBeFlagged = study.flow.some((stage) => stage.step === "check");
      world.shouldMiss = true;
    }
    if (person.withdrawn_at) world.withdrew++;
    const theirs = new Set([
      ...(entered.get(person.participant_id ?? "") ?? []),
      ...(entered.get(`${person.world_id}:${person.seat}`) ?? []),
    ]);
    const unseen = allStages.filter(
      (key) => !theirs.has(key) && !skipped.has(`${person.world_id}:${person.seat}:${key}`),
    );
    for (const key of unseen) world.missed.push(`${person.seat}: ${key}`);
    for (const problem of one.problems) world.problems.push(`${person.seat}: ${problem}`);
  }
  // What the people did in the Messenger look. Members' reactions and quotes aren't counted.
  const theirSeats = new Set(people.map((person) => `${person.world_id}:${person.seat}`));
  const count = (file: string, what: keyof WorldSeen["acted"], seatColumn: string) => {
    for (const row of csv(file)) {
      const world = byWorld.get(row.world_id ?? "");
      if (!world || !theirSeats.has(`${row.world_id}:${row[seatColumn]}`)) continue;
      if (what !== "replies" || row.reply_to) world.acted[what]++;
    }
  };
  count("reactions.csv", "reactions", "seat");
  count("forwards.csv", "forwards", "seat");
  count("articles.csv", "articles", "seat");
  count("messages.csv", "replies", "from_seat");
  const windows = new Map<string, string>();
  for (const row of csv("windows.csv")) {
    const how = row.how === "quick" ? "quick reply" : "typing";
    windows.set(
      `${row.world_id}:${row.stage}`,
      row.outcome === "answered" ? `answered by ${how}` : row.outcome || "still open",
    );
  }
  for (const row of csv("rounds.csv")) {
    byWorld.get(row.world_id ?? "")?.rounds.push({
      stage: row.stage ?? "",
      ended: row.end_reason || "not ended",
      reached: row.reached ?? "",
      deviationPct: row.deviation_pct ?? "",
      window: windows.get(`${row.world_id}:${row.stage}`) ?? "",
    });
  }
  const seen = new Map<string, WorldSeen[]>();
  for (const world of byWorld.values()) {
    seen.set(world.cell, [...(seen.get(world.cell) ?? []), world]);
  }
  const cellReports: CellSeen[] = [...seen.entries()]
    .map(([cell, worlds]) => ({
      cell,
      worlds,
      ok: worlds.every(
        (world) =>
          world.missed.length === 0 &&
          world.problems.length === 0 &&
          // Everyone who should be there is, and the check flag is where the missing player is
          // and nowhere else: a flag on an attentive pair means the check disagrees with its page.
          world.endings.length === peopleIn(study) &&
          world.flagged === world.shouldBeFlagged &&
          world.endings.every((ending) => ending === "finished") &&
          world.rounds.every((round) => round.ended !== "not ended") &&
          // Every question was met, missed only by the silent player, and by them every time.
          world.rounds.every(
            (round) =>
              round.window === "" ||
              (world.shouldMiss ? round.window === "missed" : round.window.startsWith("answered")),
          ),
      ),
    }))
    .sort((a, b) => a.cell.localeCompare(b.cell));
  const gaps = [...unfilled(files, requiredFor(study)), ...unanswered(files, study)];
  const unrun = cells(study)
    .map((cell) => cell.key)
    .filter((key) => !seen.has(key));
  return {
    launchId,
    seed,
    cells: cellReports,
    unrun,
    unseated,
    unfilled: gaps,
    ok:
      unrun.length === 0 &&
      unseated.length === 0 &&
      gaps.length === 0 &&
      cellReports.every((cell) => cell.ok),
  };
}

/** The report as Markdown: a line for each cell, then each world's rounds and anything wrong. */
export function reportText(simulated: Simulated): string {
  const lines = [
    "# Simulation report",
    "",
    `Launch ${simulated.launchId}, seed ${simulated.seed}.`,
    "",
  ];
  for (const cell of simulated.cells) {
    lines.push(`## Cell ${cell.cell}: ${cell.ok ? "passed" : "FAILED"}`);
    for (const world of cell.worlds) {
      lines.push(
        "",
        `World ${world.worldId}: ${world.endings.join(", ")}${world.flagged ? "; flagged at a check" : ""}${world.flagged === world.shouldBeFlagged ? "" : world.flagged ? " (nobody here was meant to miss)" : "; NOT flagged, though one person missed every check"}${world.withdrew ? `; ${world.withdrew} withdrew` : ""}.`,
      );
      for (const round of world.rounds) {
        const said = [`ended by ${round.ended}`];
        // A round of the map task, not a scripted one: how the drawing went.
        if (round.window === "") {
          said.push(
            round.reached === "true" ? "reached the finish" : "didn't reach the finish",
            round.deviationPct === ""
              ? "no drawing"
              : `${Number(round.deviationPct).toFixed(1)}% off the route`,
          );
        }
        // A scripted round: how the member's question was met.
        if (round.window === "missed") said.push("missed its window");
        else if (round.window !== "") said.push(`its question ${round.window}`);
        lines.push(`- ${round.stage}: ${said.join(", ")}`);
      }
      const { reactions, replies, forwards, articles } = world.acted;
      if (reactions + replies + forwards + articles > 0) {
        lines.push(
          `- the person reacted ${reactions} time${reactions === 1 ? "" : "s"}, replied ${replies}, forwarded ${forwards}, opened ${articles} article${articles === 1 ? "" : "s"}`,
        );
      }
      for (const missed of world.missed) lines.push(`- never reached ${missed}`);
      for (const problem of world.problems) lines.push(`- refused: ${problem}`);
    }
    lines.push("");
  }
  for (const cell of simulated.unrun)
    lines.push(`Cell ${cell} wasn't run: no world was in it.`, "");
  for (const person of simulated.unseated) lines.push(`Never seated: ${person}.`, "");
  if (simulated.unfilled.length === 0) {
    lines.push("Every field the analysis needs was filled.", "");
  } else {
    lines.push("Fields the analysis needs that were left empty:");
    for (const gap of simulated.unfilled) lines.push(`- ${gap}`);
    lines.push("");
  }
  lines.push(simulated.ok ? "All cells passed." : "Some cells FAILED: see above.");
  return `${lines.join("\n")}\n`;
}
