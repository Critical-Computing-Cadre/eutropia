import path from "node:path";
import {
  createDb,
  importStudy,
  launchStudy,
  messages,
  participants,
  seats,
  worlds,
} from "@eutropia/db";
import { testTeam } from "@eutropia/db/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import {
  API_PORTS,
  APP_PORT,
  PROLIFIC_PORT,
  STAND_IN_REPLY,
  STAND_IN_SUGGESTIONS,
} from "../playwright.config.ts";
import { next, openAt } from "./shared.ts";

const databaseUrl = process.env.E2E_DATABASE_URL ?? "";
const database = createDb(databaseUrl);
test.afterAll(async () => {
  await database.close();
});

const prolific = `http://localhost:${PROLIFIC_PORT}`;

/** The smart-replies example, with a short chat. */
async function launched(seconds = 60) {
  const folder = path.resolve(import.meta.dirname, "../../studies/examples/smart-replies");
  const loaded = await loadStudy(folder);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const checked = parseStudy({
    ...loaded.study,
    name: `smart-replies-${crypto.randomUUID()}`,
    flow: loaded.study.flow.map((stage) =>
      stage.step === "activity" ? { ...stage, seconds } : stage,
    ),
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(database.db, checked.study, await testTeam(database.db));
  const launch = await launchStudy(database.db, { ...version, by: "a browser test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  const link = `http://localhost:${APP_PORT}/?study=${launch.code}`;
  const startFor = (pid: string) =>
    `${prolific}/start?to=${encodeURIComponent(link)}&pid=${encodeURIComponent(pid)}`;
  return { ...version, ...launch, startFor };
}

const pid = () => `pid-${crypto.randomUUID()}`;

async function toLobby(page: Page) {
  await expect(page.getByTestId("stage-page")).toBeVisible();
  await next(page);
  await expect(page.getByTestId("stage-lobby")).toBeVisible();
}

async function arrive(browser: Browser, start: string, port: number, width = 1280) {
  const opened = await openAt(browser, start, port, { width, height: 800 });
  await toLobby(opened.page);
  return opened;
}

test("suggestions show for the seats the condition gives them, and what was taken is recorded", async ({
  browser,
}) => {
  const l = await launched();
  const a = await arrive(browser, l.startFor(pid()), API_PORTS[0]);
  const b = await arrive(browser, l.startFor(pid()), API_PORTS[1], 390);
  for (const { page } of [a, b]) await expect(page.getByTestId("stage-activity")).toBeVisible();
  const [world] = await database.db.select().from(worlds).where(eq(worlds.launchId, l.launchId));
  const bHasThem = world?.cellKey === "both";

  await b.page.getByTestId("message-input").fill("Where first?");
  await b.page.getByTestId("send-button").click();
  // Seat a always has suggestions, in both conditions.
  await expect(a.page.getByTestId("suggestions")).toBeVisible();
  for (const [index, text] of STAND_IN_SUGGESTIONS.entries()) {
    await expect(a.page.getByTestId(`suggestion-${index}`)).toHaveText(text);
  }
  // Pressing one fills the box. It's changed, then sent.
  await a.page.getByTestId("suggestion-1").click();
  await expect(a.page.getByTestId("message-input")).toHaveValue(STAND_IN_SUGGESTIONS[1] ?? "");
  await a.page.getByTestId("message-input").fill(`${STAND_IN_SUGGESTIONS[1]} The cafe?`);
  await expect(a.page.getByTestId("suggestions")).toBeVisible();
  await a.page.getByTestId("send-button").click();
  await expect(a.page.getByTestId("suggestions")).toHaveCount(0);
  await expect(b.page.getByTestId("bubble-theirs")).toHaveText(
    `${STAND_IN_SUGGESTIONS[1]} The cafe?`,
  );

  const [sent] = await database.db
    .select({ index: messages.suggestionIndex, id: messages.suggestionId })
    .from(messages)
    .innerJoin(seats, eq(seats.id, messages.fromSeatId))
    .where(and(eq(seats.worldId, world?.id ?? ""), eq(seats.key, "a")));
  expect(sent?.index).toBe(1);
  expect(sent?.id).not.toBeNull();

  // Seat b has them only in the condition that gives them to both, in one row that scrolls.
  if (bHasThem) {
    await expect(b.page.getByTestId("suggestions")).toBeVisible();
    const width = await b.page.evaluate<number>("document.documentElement.scrollWidth");
    expect(width).toBeLessThanOrEqual(390);
  } else {
    await b.page.waitForTimeout(800);
    await expect(b.page.getByTestId("suggestions")).toHaveCount(0);
    expect(b.received.join("\n")).not.toContain(STAND_IN_SUGGESTIONS[0]);
  }
});

const waitedFor = (launchId: string, seconds: number) =>
  database.db
    .update(participants)
    .set({ waitingSince: sql`clock_timestamp() - ${`${seconds} seconds`}::interval` })
    .where(and(eq(participants.launchId, launchId), isNotNull(participants.waitingSince)));

test("someone nobody comes for is told their partner is an AI, and chats with it", async ({
  browser,
}) => {
  const l = await launched();
  const { page, received } = await arrive(browser, l.startFor(pid()), API_PORTS[0]);
  // The lobby doesn't end the study here, so the app says nothing of its own about the limit.
  // What happens is the research team's to say, on the lobby's page.
  await expect(page.getByTestId("wait-limit")).toHaveCount(0);
  await expect(page.getByTestId("stage-lobby")).toContainText("an AI partner");
  await waitedFor(l.launchId, 181);
  await expect(page.getByTestId("stage-told")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your partner will be an AI" })).toBeVisible();
  await page.getByTestId("continue-button").click();
  await expect(page.getByTestId("stage-activity")).toBeVisible();
  await expect(page.getByTestId("partner-ai")).toHaveText("AI");
  await page.getByTestId("message-input").fill("Hi! Where should we start?");
  await page.getByTestId("send-button").click();
  await expect(page.getByTestId("bubble-theirs")).toHaveText(STAND_IN_REPLY);
  // It was shown typing first. The time is short in tests, so it's checked in what was sent.
  const typed = received
    .map((frame) => JSON.parse(frame) as { type: string; seat?: string; on?: boolean })
    .filter((message) => message.type === "typing" && message.seat === "b");
  expect(typed.map((message) => message.on)).toEqual([true, false]);
  await expect(page.getByTestId("partner-status")).toHaveText("Online");
});

test("someone told their partner is an AI can leave instead", async ({ browser }) => {
  const l = await launched();
  const id = pid();
  const { page } = await arrive(browser, l.startFor(id), API_PORTS[1]);
  await waitedFor(l.launchId, 181);
  await expect(page.getByTestId("stage-told")).toBeVisible();
  await page.getByTestId("told-leave").click();
  await page.getByTestId("leave-dialog-confirm").click();
  await expect(page.getByText("You left the study.")).toBeVisible();
  const [person] = await database.db
    .select()
    .from(participants)
    .where(and(eq(participants.externalId, id), isNull(participants.agent)));
  expect(person?.ending).toBe("left");
});
