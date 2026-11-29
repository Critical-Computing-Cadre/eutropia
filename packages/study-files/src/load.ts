import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { type StudyDefinition, studySchema } from "./schema.ts";

export type LoadResult = { ok: true; study: StudyDefinition } | { ok: false; problems: string[] };

/** Checks a study that's already been read into memory. Each problem is one plain sentence. */
export function parseStudy(raw: unknown): LoadResult {
  const result = studySchema.safeParse(raw);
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

/** Reads and checks a study folder. Never throws for a mistake in the study itself. */
export async function loadStudy(folder: string): Promise<LoadResult> {
  const file = path.join(folder, "study.yaml");
  let text: string;
  try {
    text = await readFile(file, "utf8");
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
  return parseStudy(raw);
}
