import {
  type Cell,
  cells,
  completeStages,
  ENDINGS,
  FEATURE_KEYS,
  isComplete,
  type StudyDefinition,
} from "@eutropia/core";
import {
  answers,
  type Database,
  flaggedWorlds,
  launches,
  participants,
  readDefinition,
  recordEvent,
  seats,
  studies,
  studyVersions,
  worlds,
} from "@eutropia/db";
import { resolveFeatures } from "@eutropia/features";
import { and, asc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { csvHeader, csvRows } from "./csv.ts";
import { EVENT_MEANINGS } from "./events.ts";
import { FILES, type WorldsComplete } from "./files.ts";
import { REQUIRED_FIELDS } from "./required.ts";

const ENDING_MEANINGS: Record<(typeof ENDINGS)[number], string> = {
  finished: "Reached the end.",
  declined: "Pressed a page's decline button.",
  "no-partner": "Waited in the lobby for the whole limit, and nobody came.",
  "partner-left": "Someone else in their world left or dropped out, and the study's rule ended it.",
  left: "Pressed Leave the study.",
  dropped: "Lost their connection and didn't come back within the grace period.",
};

const FEATURE_NAMES: Record<(typeof FEATURE_KEYS)[number], string> = {
  typingIndicator: "Typing shown",
  onlineStatus: "Online shown",
  timer: "Timer",
  messageLabels: "Labels",
  suggestions: "Suggestions",
  readMarks: "Read ticks",
  reactions: "Reactions",
  replies: "Replies",
  forward: "Forwarding",
};

/** Every cell's features for every seat, for one version of the study. */
function conditions(study: StudyDefinition, number: number): string {
  const head = ["Cell", "Seat", ...FEATURE_KEYS.map((key) => FEATURE_NAMES[key]), "AI"];
  const lines = [
    `### Version ${number}`,
    "",
    `| ${head.join(" | ")} |`,
    `|${head.map(() => "---").join("|")}|`,
  ];
  for (const cell of cells(study)) {
    for (const seat of study.seats) {
      const features = resolveFeatures(study, seat.key, cell);
      const values = FEATURE_KEYS.map((key) => (features[key] ? "yes" : "no"));
      lines.push(`| ${cell.key} | ${seat.key} | ${values.join(" | ")} | ${seat.agent ?? ""} |`);
    }
  }
  return lines.join("\n");
}

function codebook(
  study: { name: string; title: string },
  launched: { code: string; number: number; openedAt: Date; closedAt: Date | null }[],
  versions: { number: number; definition: StudyDefinition }[],
): string {
  const parts = [
    `# Codebook: ${study.title} (${study.name})`,
    "",
    `Exported ${new Date().toISOString()}. Launches: ${launched
      .map(
        (launch) =>
          `${launch.code} (version ${launch.number}, opened ${launch.openedAt.toISOString()}${launch.closedAt ? `, stopped ${launch.closedAt.toISOString()}` : ""})`,
      )
      .join("; ")}.`,
    "",
    "Every file is CSV: a header, then one row per line. Times are UTC, in ISO 8601. JSON is in one cell. Text that a spreadsheet would run as a formula starts with an apostrophe. Ids join the files: participant_id, world_id, message_id, delivery_id, suggestion_id and call_id.",
    "",
  ];
  for (const file of FILES) {
    parts.push(`## ${file.name}`, "", file.about, "", "| Column | Meaning |", "|---|---|");
    for (const [name, meaning] of file.columns) parts.push(`| \`${name}\` | ${meaning} |`);
    parts.push("");
  }
  parts.push("## Endings", "");
  for (const ending of ENDINGS) parts.push(`- \`${ending}\`: ${ENDING_MEANINGS[ending]}`);
  parts.push(
    "",
    "## Conditions",
    "",
    "What each seat could see or do, in each cell. AI names the agent in a seat the study gives to an AI. An AI that took a seat because nobody came is in people.csv, not here.",
    "",
  );
  for (const version of versions) parts.push(conditions(version.definition, version.number), "");
  parts.push(
    "## Fields the analysis needs",
    "",
    "What the Report's logging lists (Sections 3.3 to 3.7) and the Blame study's case study ask for, and where each is. `pnpm study simulate` checks a run against this list, for the parts a study has.",
    "",
    "| Item | Source | File | Column | May be empty when |",
    "|---|---|---|---|---|",
  );
  for (const field of REQUIRED_FIELDS) {
    parts.push(
      `| ${field.item} | ${field.source} | ${field.file} | \`${field.column}\` | ${field.emptyWhen ?? "never"} |`,
    );
  }
  parts.push("");
  parts.push("## Event types", "");
  for (const [type, meaning] of Object.entries(EVENT_MEANINGS))
    parts.push(`- \`${type}\`: ${meaning}`);
  return `${parts.join("\n")}\n`;
}

/** One piece of one file. A file's pieces come one after another, in order. */
export interface ExportPiece {
  file: string;
  text: string;
}

/** Joins ids into a SQL list, or a list of nothing. */
function idList(ids: Iterable<string>): SQL {
  const list = [...ids].map((id) => sql`${id}::uuid`);
  return list.length > 0 ? sql.join(list, sql`, `) : sql`null::uuid`;
}

/**
 * Which worlds count as complete, for the studies that replace worlds: every seat a person held
 * has answered each stage its cell names. `judged` is every world of such a study, `done` the
 * ones that are complete. Worked out as of the moment the export started.
 */
async function completeness(
  db: Database,
  chosen: { id: string; versionId: string }[],
): Promise<WorldsComplete> {
  const done: string[] = [];
  const judged: string[] = [];
  const versionOf = new Map(chosen.map((launch) => [launch.id, launch.versionId]));
  const definitions = new Map<string, StudyDefinition>();
  for (const versionId of new Set(versionOf.values())) {
    definitions.set(versionId, await readDefinition(db, versionId));
  }
  if (chosen.length === 0) return { judged: idList([]), done: idList([]) };
  const launchIds = chosen.map((launch) => launch.id);
  const made = await db
    .select({
      id: worlds.id,
      launchId: worlds.launchId,
      cellKey: worlds.cellKey,
      cell: worlds.cell,
    })
    .from(worlds)
    .where(inArray(worlds.launchId, launchIds));
  for (const world of made) {
    const study = definitions.get(versionOf.get(world.launchId ?? "") ?? "");
    const required = study
      ? completeStages(study, { key: world.cellKey, levels: world.cell } as Cell)
      : null;
    if (required === null) continue;
    judged.push(world.id);
    const held = await db
      .select({ key: seats.key })
      .from(seats)
      .innerJoin(participants, eq(participants.seatId, seats.id))
      .where(
        and(
          eq(seats.worldId, world.id),
          isNull(participants.agent),
          eq(participants.scripted, false),
        ),
      );
    const given = await db
      .selectDistinct({ key: seats.key, stageKey: answers.stageKey })
      .from(answers)
      .innerJoin(seats, eq(seats.id, answers.seatId))
      .where(eq(seats.worldId, world.id));
    const answered = new Map<string, Set<string>>();
    for (const row of given) {
      answered.set(row.key, (answered.get(row.key) ?? new Set()).add(row.stageKey));
    }
    if (
      isComplete(
        answered,
        required,
        held.map((seat) => seat.key),
      )
    ) {
      done.push(world.id);
    }
  }
  return { judged: idList(judged), done: idList(done) };
}

/** Turns a query into the text and values a cursor takes. */
const dialect = new PgDialect({ casing: "snake_case" });

/** Rows read from Postgres at a time. Only this many are ever held. */
const BATCH_ROWS = 1000;

/**
 * Everything a study recorded, as CSV files that join on ids, and a codebook that says what
 * every file and column is, and what every condition gave every seat. One launch, or all of
 * them. Words people wrote are in it, so whoever asks has to be allowed to see them. The export
 * itself is recorded, without any of it, once the last piece has been taken.
 *
 * It comes out a piece at a time, read from the database a batch of rows at a time, so a launch
 * of any size never has to fit in memory. Whoever takes the pieces sets the pace.
 */
export async function* streamExport(
  db: Database,
  studyId: string,
  options: { launchId?: string | undefined; by: string },
  tuning: { batchRows?: number } = {},
): AsyncGenerator<ExportPiece> {
  const [study] = await db.select().from(studies).where(eq(studies.id, studyId));
  if (!study) throw new Error(`There's no study ${studyId}.`);
  const all = await db
    .select({
      id: launches.id,
      code: launches.code,
      versionId: launches.versionId,
      number: studyVersions.number,
      openedAt: launches.openedAt,
      closedAt: launches.closedAt,
      simulated: launches.simulated,
    })
    .from(launches)
    .innerJoin(studyVersions, eq(studyVersions.id, launches.versionId))
    .where(eq(launches.studyId, studyId))
    .orderBy(asc(launches.openedAt));
  // A simulated launch is a check of the study, not data: it's exported only when named.
  const chosen = options.launchId
    ? all.filter((launch) => launch.id === options.launchId)
    : all.filter((launch) => !launch.simulated);
  if (options.launchId && chosen.length === 0) {
    throw new Error(`The study has no launch ${options.launchId}.`);
  }
  // No launches still gives every file, empty.
  const ids =
    chosen.length > 0
      ? sql.join(
          chosen.map((launch) => sql`${launch.id}::uuid`),
          sql`, `,
        )
      : sql`null::uuid`;

  // Found once for every world, from each version's frozen checks, before any file is read.
  const worldIds =
    chosen.length > 0
      ? (
          await db
            .select({ id: worlds.id })
            .from(worlds)
            .where(
              inArray(
                worlds.launchId,
                chosen.map((launch) => launch.id),
              ),
            )
        ).map((world) => world.id)
      : [];
  const flagged = await flaggedWorlds(db, worldIds);
  const flaggedList =
    flagged.size > 0
      ? sql.join(
          [...flagged].map((id) => sql`${id}::uuid`),
          sql`, `,
        )
      : sql`null::uuid`;

  const complete = await completeness(db, chosen);

  for (const file of FILES) {
    const columns = file.columns.map(([name]) => name);
    yield { file: file.name, text: csvHeader(columns) };
    // A cursor, on the same client `db.execute` uses, so rows come back in the same shape.
    const query = dialect.sqlToQuery(file.query(ids, flaggedList, complete));
    const cursor = db.$client
      .unsafe<Record<string, unknown>[]>(query.sql, query.params as never[])
      .cursor(tuning.batchRows ?? BATCH_ROWS);
    for await (const rows of cursor) {
      yield { file: file.name, text: csvRows(columns, rows) };
    }
  }
  const versionIds = [...new Set(chosen.map((launch) => launch.versionId))];
  const versions = [];
  for (const versionId of versionIds) {
    const number = chosen.find((launch) => launch.versionId === versionId)?.number ?? 0;
    versions.push({ number, definition: await readDefinition(db, versionId) });
  }
  const definition = versions[0]?.definition;
  yield {
    file: "codebook.md",
    text: codebook({ name: study.name, title: definition?.title ?? study.name }, chosen, versions),
  };

  await recordEvent(db, {
    type: "study.exported",
    payload: { studyId, launchId: options.launchId ?? null, by: options.by },
  });
}

/** The whole export at once, file by file. Only for a study known to be small, as in tests. */
export async function exportStudy(
  db: Database,
  studyId: string,
  options: { launchId?: string | undefined; by: string },
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for await (const piece of streamExport(db, studyId, options)) {
    files.set(piece.file, (files.get(piece.file) ?? "") + piece.text);
  }
  return files;
}
