import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { cellAt, ENDINGS } from "@eutropia/core";
import { loadStudy } from "@eutropia/study-files";
import { expect, test } from "vitest";
import {
  cellLines,
  codeLine,
  idsFromFile,
  missingKey,
  reportLine,
  returnLine,
  seedFrom,
} from "./study.ts";

test("a file of ids has one on a line, with blank lines and # lines left out", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "ids-"));
  await writeFile(path.join(folder, "ids.txt"), "# the pilot\npid-1\r\n\n  pid-2  \npid-3\n");
  expect(await idsFromFile("ids.txt", folder)).toEqual(["pid-1", "pid-2", "pid-3"]);
});

test("a file that isn't there is said to be missing, and is never taken for an id", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "ids-"));
  await expect(idsFromFile("ids.txt", folder)).rejects.toThrow("There's no file ids.txt");
});

test("a report is one line: when, who, where, and what they wrote", () => {
  const at = new Date("2026-11-30T10:00:00.000Z");
  const base = { at, participantId: "p-1", text: "It froze.\nTwice." };
  expect(reportLine({ ...base, externalId: "pid-9", seat: "a", stageKey: "chat" })).toBe(
    "2026-11-30T10:00:00.000Z  pid-9  (chat, seat a)  It froze. Twice.",
  );
  expect(reportLine({ ...base, externalId: null, seat: null, stageKey: "consent" })).toBe(
    "2026-11-30T10:00:00.000Z  participant p-1  (consent)  It froze. Twice.",
  );
});

test("a report with no words says so", () => {
  const at = new Date("2026-11-30T10:00:00.000Z");
  const line = reportLine({
    at,
    participantId: "p-1",
    text: "  \n ",
    externalId: "pid-9",
    seat: null,
    stageKey: "chat",
  });
  expect(line).toBe("2026-11-30T10:00:00.000Z  pid-9  (chat)  (no words)");
});

test("a study that calls Anthropic can't be launched without a key, and one that calls nothing can", () => {
  const calls = { models: { suggest: { provider: "anthropic" as const } } };
  expect(missingKey(calls, {})).toBe(
    "This study calls Anthropic's models, and there's no ANTHROPIC_API_KEY. Put it in .env first.",
  );
  expect(missingKey(calls, { ANTHROPIC_API_KEY: "set" })).toBeNull();
  expect(missingKey({ models: {} }, {})).toBeNull();
  // An OpenAI-style server's key is its own business.
  expect(missingKey({ models: { local: { provider: "openai" as const } } }, {})).toBeNull();
});

test("a study that pays bonuses can't be launched without a Prolific token", () => {
  const pays = { models: {}, bonuses: { limitUsd: 150 } };
  const message =
    "This study pays bonuses through Prolific, and there's no PROLIFIC_TOKEN. Put it in .env first.";
  expect(missingKey(pays, {})).toBe(message);
  expect(missingKey(pays, { PROLIFIC_TOKEN: "" })).toBe(message);
  expect(missingKey(pays, { PROLIFIC_TOKEN: "set" })).toBeNull();
  expect(missingKey({ models: {} }, {})).toBeNull();
});

test("every completion code lines up in one column, however long its ending's name", () => {
  const lines = ENDINGS.map((ending) => codeLine(ending, "ABCDEFGHIJ"));
  const columns = lines.map((line) => line.indexOf("ABCDEFGHIJ"));
  expect(new Set(columns).size).toBe(1);
  for (const [index, ending] of ENDINGS.entries()) {
    expect(lines[index]).toMatch(new RegExp(`^  ${ending}  +ABCDEFGHIJ  \\S`));
  }
});

test("a return link to this computer is flagged, since a panel can't reach it", () => {
  expect(returnLine("finished", "https://p.example/done?u={id}")).toBe(
    "  finished      https://p.example/done?u={id}",
  );
  expect(returnLine("left", "http://localhost:9/out?u={id}")).toBe(
    "  left          http://localhost:9/out?u={id}  (this computer only: a panel can't reach it)",
  );
  expect(returnLine("dropped", undefined)).toBe(
    "  dropped       (none: they see the ending page only)",
  );
});

test("the list of cells is the first two blocks, each the cell cellAt gives that position", async () => {
  const loaded = await loadStudy(
    path.resolve(import.meta.dirname, "../../../studies/examples/map-task"),
  );
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const lines = cellLines(loaded.study, 12345);
  expect(lines[0]).toBe("8 cells, filled in blocks of 8:");
  const listed = lines.filter((line) => /^ +\d+ {2}\S+$/.test(line));
  expect(listed).toHaveLength(16);
  for (let position = 0; position < 16; position++) {
    const label = String(position + 1).padStart(2);
    expect(listed[position]).toBe(`  ${label}  ${cellAt(loaded.study, 12345, position).key}`);
  }
  // The same seed gives the same list, every time it's worked out.
  expect(cellLines(loaded.study, 12345)).toEqual(lines);
});

test("a seed is a whole number from 0 below 2^31, and anything else is refused", () => {
  expect(seedFrom(undefined)).toBeUndefined();
  expect(seedFrom("0")).toBe(0);
  expect(seedFrom("2147483647")).toBe(2147483647);
  for (const bad of ["-1", "2147483648", "1.5", "seven", ""]) {
    expect(() => seedFrom(bad), bad).toThrow(
      `A seed is a whole number from 0 to 2147483647, not "${bad}".`,
    );
  }
});
