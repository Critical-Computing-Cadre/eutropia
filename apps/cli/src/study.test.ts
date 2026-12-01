import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ENDINGS } from "@eutropia/core";
import { expect, test } from "vitest";
import { codeLine, idsFromFile, missingKey, reportLine } from "./study.ts";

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

test("every completion code lines up in one column, however long its ending's name", () => {
  const lines = ENDINGS.map((ending) => codeLine(ending, "ABCDEFGHIJ"));
  const columns = lines.map((line) => line.indexOf("ABCDEFGHIJ"));
  expect(new Set(columns).size).toBe(1);
  for (const [index, ending] of ENDINGS.entries()) {
    expect(lines[index]).toMatch(new RegExp(`^  ${ending}  +ABCDEFGHIJ  \\S`));
  }
});
