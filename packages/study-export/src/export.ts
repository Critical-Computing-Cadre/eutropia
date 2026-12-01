import { cells, ENDINGS, FEATURE_KEYS, type StudyDefinition } from "@eutropia/core";
import {
  type Database,
  launches,
  readDefinition,
  recordEvent,
  studies,
  studyVersions,
} from "@eutropia/db";
import { resolveFeatures } from "@eutropia/features";
import { asc, eq, sql } from "drizzle-orm";
import { toCsv } from "./csv.ts";
import { EVENT_MEANINGS } from "./events.ts";
import { FILES } from "./files.ts";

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
  parts.push("## Event types", "");
  for (const [type, meaning] of Object.entries(EVENT_MEANINGS))
    parts.push(`- \`${type}\`: ${meaning}`);
  return `${parts.join("\n")}\n`;
}

/**
 * Everything a study recorded, as CSV files that join on ids, and a codebook that says what
 * every file and column is, and what every condition gave every seat. One launch, or all of
 * them. Words people wrote are in it, so whoever asks has to be allowed to see them. The export
 * itself is recorded, without any of it.
 */
export async function exportStudy(
  db: Database,
  studyId: string,
  options: { launchId?: string | undefined; by: string },
): Promise<Map<string, string>> {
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
    })
    .from(launches)
    .innerJoin(studyVersions, eq(studyVersions.id, launches.versionId))
    .where(eq(launches.studyId, studyId))
    .orderBy(asc(launches.openedAt));
  const chosen = options.launchId ? all.filter((launch) => launch.id === options.launchId) : all;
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

  const files = new Map<string, string>();
  for (const file of FILES) {
    const rows = await db.execute<Record<string, unknown>>(file.query(ids));
    files.set(
      file.name,
      toCsv(
        file.columns.map(([name]) => name),
        [...rows],
      ),
    );
  }
  const versionIds = [...new Set(chosen.map((launch) => launch.versionId))];
  const versions = [];
  for (const versionId of versionIds) {
    const number = chosen.find((launch) => launch.versionId === versionId)?.number ?? 0;
    versions.push({ number, definition: await readDefinition(db, versionId) });
  }
  const definition = versions[0]?.definition;
  files.set(
    "codebook.md",
    codebook({ name: study.name, title: definition?.title ?? study.name }, chosen, versions),
  );

  await recordEvent(db, {
    type: "study.exported",
    payload: { studyId, launchId: options.launchId ?? null, by: options.by },
  });
  return files;
}
