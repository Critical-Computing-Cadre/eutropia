import path from "node:path";
import { cellAt } from "@eutropia/core";
import {
  createDb,
  importStudy,
  launchStudy,
  participants,
  seats,
  stopLaunch,
  worlds,
} from "@eutropia/db";
import { testTeam } from "@eutropia/db/testing";
import { loadStudy } from "@eutropia/study-files";
import { type Browser, expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { API_PORTS, SURVEY_PORT } from "../playwright.config.ts";
import { next, openAt, pick, toChat } from "./shared.ts";

const databaseUrl = process.env.E2E_DATABASE_URL ?? "";
const database = createDb(databaseUrl);
test.afterAll(async () => {
  await database.close();
});

/**
 * The day-out example with a chat of a few seconds and the stand-in survey, imported for a team
 * and launched, the way `study import` and `study launch` do it.
 */
async function launched(seconds: number) {
  const folder = path.resolve(import.meta.dirname, "../../studies/examples/day-out");
  const loaded = await loadStudy(folder);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const study = {
    ...loaded.study,
    name: `day-out-${crypto.randomUUID()}`,
    flow: loaded.study.flow.map((stage) => {
      if (stage.step === "activity") return { ...stage, seconds };
      if (stage.step === "link") {
        const url = `http://localhost:${SURVEY_PORT}/?seat={seat}&world={world}&return={return}`;
        return { ...stage, url };
      }
      return stage;
    }),
  };
  const version = await importStudy(database.db, study, await testTeam(database.db));
  const launch = await launchStudy(database.db, { ...version, by: "a browser test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  return { ...version, ...launch, study, link: `/?study=${launch.code}` };
}

/** Opens the study's link, as anyone recruited would, and waits for the first page. */
async function arrive(browser: Browser, link: string, apiPort: number) {
  const opened = await openAt(browser, link, apiPort);
  await expect(opened.page.getByTestId("stage-page")).toBeVisible();
  return opened;
}

test("two people open the same link and go through a whole session together", async ({
  browser,
}) => {
  const l = await launched(8);
  const { page: a } = await arrive(browser, l.link, API_PORTS[0]);
  const { page: b } = await arrive(browser, l.link, API_PORTS[1]);

  // Each does the first stages alone. The first to finish them waits in the lobby.
  await toChat(a);
  await expect(a.getByTestId("stage-lobby")).toBeVisible();
  expect(await database.db.$count(worlds, eq(worlds.launchId, l.launchId))).toBe(0);
  await toChat(b);
  await expect(a.getByTestId("stage-activity")).toBeVisible({ timeout: 3000 });
  await expect(b.getByTestId("stage-activity")).toBeVisible({ timeout: 3000 });

  // They were given the two seats of one world, in the cell the launch's seed gives position 0.
  const seated = await database.db
    .select({ worldId: worlds.id, cellKey: worlds.cellKey, seat: seats.key, seatId: seats.id })
    .from(participants)
    .innerJoin(seats, eq(seats.id, participants.seatId))
    .innerJoin(worlds, eq(worlds.id, seats.worldId))
    .where(eq(participants.launchId, l.launchId));
  expect(seated.map((row) => row.seat).toSorted()).toEqual(["a", "b"]);
  expect(new Set(seated.map((row) => row.worldId)).size).toBe(1);
  expect(seated[0]?.cellKey).toBe(cellAt(l.study, l.seed, 0).key);

  await a.getByTestId("message-input").fill("The museum, then?");
  await a.getByTestId("send-button").click();
  await expect(b.getByTestId("bubble-theirs")).toHaveText("The museum, then?");
  await b.getByTestId("message-input").fill("Yes, and the aquarium");
  await b.getByTestId("message-input").press("Enter");
  await expect(a.getByTestId("bubble-theirs")).toHaveText("Yes, and the aquarium");

  // A reload in the middle of the chat: the same person, the same seat, the same messages.
  await b.reload();
  await expect(b.getByTestId("stage-activity")).toBeVisible();
  await expect(b.getByTestId("bubble-theirs")).toHaveText("The museum, then?");
  await expect(b.getByTestId("bubble-mine")).toHaveText("Yes, and the aquarium");
  expect(
    await database.db.$count(participants, eq(participants.launchId, l.launchId)),
    "a reload made a new person",
  ).toBe(2);

  // The chat ends for both, and one of them goes on to the survey.
  await expect(a.getByTestId("stage-questions")).toBeVisible({ timeout: 15_000 });
  await expect(b.getByTestId("stage-questions")).toBeVisible({ timeout: 15_000 });
  await pick(a, "enjoy", 6);
  await pick(a, "agreed", "yes");
  await next(a);
  await expect(a.getByTestId("stage-link")).toBeVisible();
  await next(a);

  // The survey is told who this is, and how to send them back. The way back is the study's own
  // public link: nothing in it would let whoever reads the survey's data in as this person.
  await expect(a.locator("#world")).toHaveText(seated[0]?.worldId ?? "");
  const given = new URL(a.url()).searchParams;
  const back = given.get("return") ?? "";
  expect(back).toContain(`study=${l.code}`);
  expect(back).toContain("back=survey");
  expect(back).not.toContain("link=");
  expect(new URL(back).searchParams.size).toBe(2);
  expect(seated.map((row) => row.seatId)).toContain(given.get("seat"));

  await a.locator("#finish").click();
  await expect(a.getByTestId("stage-end")).toBeVisible();
  await expect(a.getByRole("heading", { name: "Thank you" })).toBeVisible();
  expect(await database.db.$count(participants, eq(participants.launchId, l.launchId))).toBe(2);
});

test("after a study is stopped, new people are told so, and people already in carry on", async ({
  browser,
}) => {
  const l = await launched(30);
  const { page: a } = await arrive(browser, l.link, API_PORTS[0]);
  const { page: b } = await arrive(browser, l.link, API_PORTS[1]);
  await next(a);
  await expect(a.getByTestId("stage-questions")).toBeVisible();

  await stopLaunch(database.db, l.studyId, "a browser test");

  const { page: late } = await openAt(browser, l.link, API_PORTS[0]);
  await expect(late.getByTestId("study-closed")).toHaveText(
    "This study isn't taking new people right now.",
  );
  expect(await database.db.$count(participants, eq(participants.launchId, l.launchId))).toBe(2);

  // Both of the people already in can reload, and are where they were.
  await a.reload();
  await expect(a.getByTestId("stage-questions")).toBeVisible();
  await b.reload();
  await expect(b.getByTestId("stage-page")).toBeVisible();
});

test("a study link that doesn't exist gets one plain sentence", async ({ browser }) => {
  const { page } = await openAt(browser, "/?study=nosuchcode12", API_PORTS[0]);
  await expect(page.getByTestId("notice")).toHaveText(
    "This link doesn't work. Check it and try again.",
  );
});
