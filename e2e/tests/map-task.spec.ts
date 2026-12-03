import path from "node:path";
import { createDb, importStudy, launchStudy, worlds } from "@eutropia/db";
import { testTeam } from "@eutropia/db/testing";
import { exportStudy, readCsv } from "@eutropia/study-export";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { expect, type Page, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { API_PORTS, APP_PORT, PROLIFIC_PORT } from "../playwright.config.ts";
import { next, openAt, pick } from "./shared.ts";

const database = createDb(process.env.E2E_DATABASE_URL ?? "");
test.afterAll(async () => {
  await database.close();
});

const prolific = `http://localhost:${PROLIFIC_PORT}`;

/** The round left to run out its time. The others are long, and end by Finish. */
const TIMED_OUT = 3;

/** The map-task example, with no delay on messages, and round 3 short enough to run out. */
async function launched() {
  const folder = path.resolve(import.meta.dirname, "../../studies/examples/map-task");
  const loaded = await loadStudy(folder);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const checked = parseStudy({
    ...loaded.study,
    name: `map-task-${crypto.randomUUID()}`,
    delay: { kind: "none" },
    flow: loaded.study.flow.map((stage) =>
      stage.step === "activity"
        ? { ...stage, seconds: stage.key === `round-${TIMED_OUT}` ? 10 : 300 }
        : stage,
    ),
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(database.db, checked.study, await testTeam(database.db));
  const launch = await launchStudy(database.db, { ...version, by: "a browser test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  const link = `http://localhost:${APP_PORT}/?study=${launch.code}`;
  const startFor = (pid: string) =>
    `${prolific}/start?to=${encodeURIComponent(link)}&pid=${encodeURIComponent(pid)}`;
  return { ...version, launchId: launch.launchId, startFor };
}

/**
 * The right answers to the two checks in a world of this launch. Cells a and b have the rewriter
 * on first, and c and d have it off first; the check asks whose messages it can change. The check
 * before the practice is only asked when the rewriter is on, so for c and d it has no answer: the
 * pair goes past it unseen.
 */
async function rightAnswers(launchId: string): Promise<{ first: string | null; second: string }> {
  const [world] = await database.db
    .select({ cell: worlds.cellKey })
    .from(worlds)
    .where(eq(worlds.launchId, launchId));
  if (!world) throw new Error("expected a world");
  const rewriterFirst = world.cell.startsWith("a") || world.cell.startsWith("b");
  return rewriterFirst ? { first: "both", second: "neither" } : { first: null, second: "both" };
}

/**
 * Answers a check: chooses an option and submits it. Submit is off until something is chosen.
 * A right answer moves on by itself.
 */
async function answer(page: Page, option: string) {
  await expect(page.getByTestId("stage-check")).toBeVisible();
  await expect(page.getByTestId("check-submit")).toBeDisabled();
  await page.getByTestId(`check-option-${option}`).click();
  await page.getByTestId("check-submit").click();
}

/** Draws a line through points given as fractions of the map, as a mouse would. */
async function draw(page: Page, points: [number, number][]) {
  const box = await page.getByTestId("map-panel").locator("svg").first().boundingBox();
  if (!box) throw new Error("expected the map to be on screen");
  const at = ([x, y]: [number, number]) => [box.x + x * box.width, box.y + y * box.height] as const;
  const [first, ...rest] = points;
  if (!first) return;
  await page.mouse.move(...at(first));
  await page.mouse.down();
  for (const point of rest) await page.mouse.move(...at(point), { steps: 8 });
  await page.mouse.up();
}

/** A page stage's heading. The study's title, in the top bar, is a heading too. */
const heading = (page: Page, name: string) =>
  page.getByTestId("stage-page").getByRole("heading", { name });

// The plan's test of Phase 1b step 1: two people on two server copies through the map task, from
// consent to the export.
test("two people through the map task: practice, four rounds with roles swapping, and the export", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const l = await launched();
  const opened = [
    await openAt(browser, l.startFor("map-ada"), API_PORTS[0]),
    await openAt(browser, l.startFor("map-ben"), API_PORTS[1]),
  ];
  const [a, b] = opened.map((person) => person.page);
  if (!a || !b) throw new Error("expected two people");

  // Consent, the lobby, and the page that says there's a partner.
  for (const page of [a, b]) {
    await expect(heading(page, "Find the route")).toBeVisible();
    await next(page);
  }
  for (const page of [a, b]) {
    await expect(heading(page, "You have a partner")).toBeVisible();
    await next(page);
  }
  // What the channel is like in the first rounds, for this world's cell, and a check on it.
  const right = await rightAnswers(l.launchId);
  for (const page of [a, b]) {
    await expect(heading(page, "How messages reach your partner")).toBeVisible();
    await next(page);
  }
  if (right.first !== null) for (const page of [a, b]) await answer(page, right.first);

  // The practice round. The world drew who gives first; the other draws.
  for (const page of [a, b]) await expect(page.getByTestId("stage-activity")).toBeVisible();
  for (const page of [a, b])
    await expect(page.getByTestId("round-label")).toContainText("Practice");
  const drawsFirst = (await a.getByTestId("round-label").textContent())?.includes("drawing")
    ? a
    : b;
  const givesFirst = drawsFirst === a ? b : a;
  const giverFrames = opened[givesFirst === a ? 0 : 1]?.received ?? [];
  await expect(givesFirst.getByTestId("round-label")).toHaveText(
    "Practice round · You're giving directions",
  );
  await expect(drawsFirst.getByTestId("round-label")).toHaveText(
    "Practice round · You're drawing the route",
  );
  // Only the giver sees the route, and only the follower can finish.
  await expect(givesFirst.getByTestId("map-route")).toHaveCount(1);
  await expect(drawsFirst.getByTestId("map-route")).toHaveCount(0);
  await expect(givesFirst.getByTestId("finish-button")).toHaveCount(0);

  await givesFirst.getByTestId("message-input").fill("Go up past the Red Barn to the top right.");
  await givesFirst.getByTestId("send-button").click();
  await expect(drawsFirst.getByTestId("bubble-theirs")).toHaveText(
    "Go up past the Red Barn to the top right.",
  );
  await draw(drawsFirst, [
    [0.1, 0.85],
    [0.4, 0.65],
    [0.85, 0.2],
  ]);
  await expect(drawsFirst.getByTestId("map-line")).toHaveCount(1);
  // The giver's page shows no line, and the giver was never sent one.
  await givesFirst.waitForTimeout(500);
  await expect(givesFirst.getByTestId("map-line")).toHaveCount(0);
  expect(giverFrames.join("\n")).not.toContain('"type":"strokes"');

  // Finish asks first.
  await drawsFirst.getByTestId("finish-button").click();
  await expect(drawsFirst.getByTestId("finish-dialog")).toContainText(
    "Your drawing will be scored as it is now.",
  );
  await drawsFirst.getByTestId("finish-dialog-confirm").click();

  // The practice round has no questions and no score: next is the privacy page.
  for (const page of [a, b]) {
    await expect(heading(page, "Before the main rounds")).toBeVisible();
    await next(page);
  }

  for (let round = 1; round <= 4; round++) {
    // Roles swap every round: whoever drew in the practice gives in rounds 1 and 3.
    const follower = round % 2 === 1 ? givesFirst : drawsFirst;
    const giver = follower === a ? b : a;
    if (round === 3) {
      // The channel changes for the second block: announced, and checked again.
      for (const page of [a, b]) {
        await expect(heading(page, "A change for the rest of the session")).toBeVisible();
        await next(page);
      }
      // One of them gets it wrong first: told so, with the choice cleared, and one try left.
      await answer(a, "mine");
      await expect(a.getByTestId("check-wrong")).toHaveText(
        "That's not right. You have 1 more try.",
      );
      await expect(a.getByTestId("check-submit")).toBeDisabled();
      for (const page of [a, b]) await answer(page, right.second);
    }
    for (const page of [a, b]) await expect(page.getByTestId("stage-activity")).toBeVisible();
    await expect(follower.getByTestId("round-label")).toHaveText(
      `Round ${round} of 4 · You're drawing the route`,
    );
    await expect(giver.getByTestId("round-label")).toHaveText(
      `Round ${round} of 4 · You're giving directions`,
    );
    await expect(giver.getByTestId("map-route")).toHaveCount(1);
    await expect(follower.getByTestId("map-route")).toHaveCount(0);
    // Each round starts with an empty chat.
    for (const page of [a, b]) {
      await expect(page.getByTestId("bubble-theirs")).toHaveCount(0);
      await expect(page.getByTestId("bubble-mine")).toHaveCount(0);
    }

    if (round === TIMED_OUT) {
      // Nothing is drawn, and nobody presses Finish: the round ends when its time is up.
    } else {
      await giver.getByTestId("message-input").fill(`Round ${round}: start at the bottom left.`);
      await giver.getByTestId("send-button").click();
      await expect(follower.getByTestId("bubble-theirs")).toHaveText(
        `Round ${round}: start at the bottom left.`,
      );
      await draw(follower, [
        [0.08, 0.9],
        [0.3, 0.7],
        [0.55, 0.62],
        [0.86, 0.12],
      ]);
      await expect(follower.getByTestId("map-line")).toHaveCount(1);
      await expect(giver.getByTestId("map-line")).toHaveCount(0);
      await follower.getByTestId("finish-button").click();
      await follower.getByTestId("finish-dialog-confirm").click();
    }

    // The change question, the score, and the judge question, the same for both.
    for (const page of [a, b]) {
      await expect(page.getByTestId("question-differed")).toBeVisible({ timeout: 15_000 });
      await pick(page, "differed", "unsure");
      await next(page);
    }
    const scores: string[] = [];
    for (const page of [a, b]) {
      await expect(page.getByTestId("stage-score")).toBeVisible();
      await expect(page.getByTestId("stage-score")).toContainText(`round ${round}`);
      await expect(page.getByTestId("round-label")).toHaveText(`Round ${round} of 4`);
      scores.push(
        `${await page.getByTestId("score-reached").textContent()} / ${await page.getByTestId("score-deviation").textContent()}`,
      );
    }
    expect(scores[0]).toBe(scores[1]);
    if (round === 1) {
      // After a reload the top bar still knows how many rounds there are.
      await a.reload();
      await expect(a.getByTestId("stage-score")).toBeVisible();
      await expect(a.getByTestId("round-label")).toHaveText("Round 1 of 4");
    }
    if (round === TIMED_OUT) expect(scores[0]).toBe("No / —");
    // The map is the cell's, so the same line can be near its route or far from it.
    else expect(scores[0]).toMatch(/^(Yes|No) \/ \d+% of the map's width$/);
    for (const page of [a, b]) await next(page);
    for (const page of [a, b]) {
      await expect(page.getByTestId("question-clear")).toBeVisible();
      await pick(page, "clear", 5);
      await next(page);
    }
  }

  // The end survey, the debrief, and the end.
  for (const page of [a, b]) {
    await expect(page.getByTestId("question-enjoy")).toBeVisible();
    await pick(page, "enjoy", 6);
    await next(page);
    await expect(heading(page, "Thank you")).toBeVisible();
    await next(page);
    await expect(page.getByTestId("stage-end")).toBeVisible();
  }

  const files = await exportStudy(database.db, l.studyId, { by: "a browser test" });
  const rounds = readCsv(files.get("rounds.csv") ?? "");
  expect(rounds.map((row) => [row.stage, row.practice, row.end_reason])).toEqual([
    ["round-0", "true", "finish"],
    ["round-1", "false", "finish"],
    ["round-2", "false", "finish"],
    ["round-3", "false", "timer"],
    ["round-4", "false", "finish"],
  ]);
  // The practice line was drawn along the practice route, so it reached the finish.
  expect(rounds[0]?.reached).toBe("true");
  expect(readCsv(files.get("strokes.csv") ?? "")).toHaveLength(4);
  const people = readCsv(files.get("people.csv") ?? "");
  for (const person of people) expect(person.ending).toBe("finished");
});
