import path from "node:path";
import { createDb, importStudy, launchStudy } from "@eutropia/db";
import { testTeam } from "@eutropia/db/testing";
import { exportStudy, readCsv } from "@eutropia/study-export";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { expect, type Page, test } from "@playwright/test";
import { API_PORTS, APP_PORT, PROLIFIC_PORT, STAND_IN_SUGGESTIONS } from "../playwright.config.ts";
import { next, openAt, pick } from "./shared.ts";

const database = createDb(process.env.E2E_DATABASE_URL ?? "");
test.afterAll(async () => {
  await database.close();
});

const prolific = `http://localhost:${PROLIFIC_PORT}`;

// The design note's test of Phase 1a: two people through `smart-replies`, from the lobby to the
// export.
test("two people through smart replies, from the lobby to the export", async ({ browser }) => {
  const folder = path.resolve(import.meta.dirname, "../../studies/examples/smart-replies");
  const loaded = await loadStudy(folder);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const checked = parseStudy({
    ...loaded.study,
    name: `smart-replies-${crypto.randomUUID()}`,
    flow: loaded.study.flow.map((stage) =>
      stage.step === "activity" ? { ...stage, seconds: 5 } : stage,
    ),
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(database.db, checked.study, await testTeam(database.db));
  const launch = await launchStudy(database.db, { ...version, by: "a browser test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  const link = `http://localhost:${APP_PORT}/?study=${launch.code}`;
  const startFor = (pid: string) =>
    `${prolific}/start?to=${encodeURIComponent(link)}&pid=${encodeURIComponent(pid)}`;

  const people: Page[] = [];
  for (const [index, pid] of ["export-ada", "export-ben"].entries()) {
    const { page } = await openAt(browser, startFor(pid), API_PORTS[index % 2] ?? API_PORTS[0]);
    await expect(page.getByTestId("stage-page")).toBeVisible();
    await next(page);
    people.push(page);
  }
  const [a, b] = people;
  if (!a || !b) throw new Error("expected two people");
  for (const page of people) await expect(page.getByTestId("stage-activity")).toBeVisible();

  await b.getByTestId("message-input").fill("Where first?");
  await b.getByTestId("send-button").click();
  await a.getByTestId("suggestion-0").click();
  await a.getByTestId("send-button").click();
  await expect(b.getByTestId("bubble-theirs").last()).toHaveText(STAND_IN_SUGGESTIONS[0] ?? "");
  await a.getByTestId("report-button").click();
  await a.getByTestId("report-text").fill("Just checking this works.");
  await a.getByTestId("report-send").click();
  await a.getByTestId("report-close").click();

  for (const page of people) {
    await expect(page.getByTestId("stage-questions")).toBeVisible({ timeout: 15_000 });
    await pick(page, "enjoy", 6);
    await next(page);
    await expect(page.getByTestId("stage-end")).toBeVisible();
  }

  const files = await exportStudy(database.db, version.studyId, { by: "a browser test" });
  const csv = (name: string) => readCsv(files.get(name) ?? "");
  const exported = csv("people.csv");
  expect(exported.map((row) => row.prolific_id).toSorted()).toEqual(["export-ada", "export-ben"]);
  for (const person of exported) expect(person.ending).toBe("finished");
  const sent = csv("messages.csv");
  expect(sent).toHaveLength(2);
  expect(sent.find((row) => row.suggestion_index === "0")?.text).toBe(STAND_IN_SUGGESTIONS[0]);
  expect(csv("shown.csv")).toHaveLength(4);
  expect(csv("answers.csv").map((row) => `${row.question}=${row.value}`)).toEqual([
    "enjoy=6",
    "enjoy=6",
  ]);
  expect(csv("reports.csv").map((row) => row.text)).toEqual(["Just checking this works."]);
  expect(csv("suggestions.csv").length).toBeGreaterThan(0);
  expect(files.get("codebook.md")).toContain("## people.csv");
});
