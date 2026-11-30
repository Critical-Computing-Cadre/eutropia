import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { idsFromFile } from "./study.ts";

test("a file of ids has one on a line, with blank lines and # lines left out", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "ids-"));
  await writeFile(path.join(folder, "ids.txt"), "# the pilot\npid-1\r\n\n  pid-2  \npid-3\n");
  expect(await idsFromFile("ids.txt", folder)).toEqual(["pid-1", "pid-2", "pid-3"]);
});

test("a file that isn't there is said to be missing, and is never taken for an id", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "ids-"));
  await expect(idsFromFile("ids.txt", folder)).rejects.toThrow("There's no file ids.txt");
});
