import path from "node:path";
import { createDb, importStudy, launchStudy, participants, reports } from "@eutropia/db";
import { testTeam } from "@eutropia/db/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { API_PORTS, APP_PORT, PROLIFIC_PORT } from "../playwright.config.ts";
import { next, openAt, pick } from "./shared.ts";

const databaseUrl = process.env.E2E_DATABASE_URL ?? "";
const database = createDb(databaseUrl);
test.afterAll(async () => {
  await database.close();
});

const prolific = `http://localhost:${PROLIFIC_PORT}`;

/**
 * The day-out example, taking its people from Prolific, without its survey: a page and questions
 * alone, the lobby, a chat, questions, the end.
 */
async function launched(options: { seconds?: number; others?: "end" | "continue" } = {}) {
  const folder = path.resolve(import.meta.dirname, "../../studies/examples/day-out");
  const loaded = await loadStudy(folder);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const checked = parseStudy({
    ...loaded.study,
    name: `day-out-${crypto.randomUUID()}`,
    recruit: { from: "prolific" },
    dropout: { graceSeconds: 5, others: options.others ?? "end" },
    flow: loaded.study.flow
      .filter((stage) => stage.step !== "link")
      .map((stage) =>
        stage.step === "activity" ? { ...stage, seconds: options.seconds ?? 120 } : stage,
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

/** From the welcome page, alone, to the lobby. */
async function toLobby(page: Page): Promise<void> {
  await expect(page.getByTestId("stage-page")).toBeVisible();
  await next(page);
  await expect(page.getByTestId("stage-questions")).toBeVisible();
  await pick(page, "often", 3);
  await pick(page, "weather", "in");
  await next(page);
}

/** Two people, through the stages before the lobby, matched and in the chat. */
async function pair(browser: Browser, l: Awaited<ReturnType<typeof launched>>) {
  const [ada, ben] = [pid(), pid()];
  const first = await openAt(browser, l.startFor(ada), API_PORTS[0]);
  await toLobby(first.page);
  await expect(first.page.getByTestId("stage-lobby")).toBeVisible();
  const second = await openAt(browser, l.startFor(ben), API_PORTS[1]);
  await toLobby(second.page);
  await expect(first.page.getByTestId("stage-activity")).toBeVisible();
  await expect(second.page.getByTestId("stage-activity")).toBeVisible();
  return { a: first, b: second, ada, ben };
}

/** Makes it look as if a wait, or an absence, began this long ago. */
const waitedFor = (launchId: string, seconds: number) =>
  database.db
    .update(participants)
    .set({ waitingSince: sql`clock_timestamp() - ${`${seconds} seconds`}::interval` })
    .where(and(eq(participants.launchId, launchId), isNotNull(participants.waitingSince)));
const awayFor = (launchId: string, seconds: number) =>
  database.db
    .update(participants)
    .set({ awaySince: sql`clock_timestamp() - ${`${seconds} seconds`}::interval` })
    .where(and(eq(participants.launchId, launchId), isNotNull(participants.awaySince)));

test("two people do the first stages alone, meet in the lobby, and finish together", async ({
  browser,
}) => {
  const l = await launched({ seconds: 5 });
  const first = await openAt(browser, l.startFor(pid()), API_PORTS[0]);
  await toLobby(first.page);
  const a = first.page;
  await expect(a.getByTestId("stage-lobby")).toBeVisible();
  await expect(a.getByRole("heading", { name: "Finding you a partner" })).toBeVisible();
  // The study's own words, the time waited, and the limit said once.
  await expect(a.getByText("You'll plan the day with one other person.")).toBeVisible();
  await expect(a.getByTestId("waited")).toHaveText(/^0:0\d$/);
  await expect(a.getByTestId("wait-limit")).toHaveText(
    "If nobody is found within 5 minutes, the study ends here.",
  );
  // The lobby is a wait, not a step.
  await expect(a.getByTestId("step")).toHaveCount(0);

  const second = await openAt(browser, l.startFor(pid()), API_PORTS[1]);
  const b = second.page;
  await expect(b.getByTestId("step")).toHaveText("Step 1 of 5");
  await toLobby(b);
  await expect(a.getByTestId("stage-activity")).toBeVisible();
  await expect(b.getByTestId("stage-activity")).toBeVisible();
  await a.getByTestId("message-input").fill("The museum, then?");
  await a.getByTestId("send-button").click();
  await expect(b.getByTestId("bubble-theirs")).toHaveText("The museum, then?");
  await expect(a.getByTestId("bubble-mine")).toHaveText("The museum, then?");

  for (const page of [a, b]) {
    await expect(page.getByTestId("stage-questions")).toBeVisible({ timeout: 15_000 });
    await pick(page, "enjoy", 6);
    await pick(page, "agreed", "yes");
    await next(page);
    await expect(page.getByTestId("completion-code")).toHaveText(l.codes.finished ?? "");
  }
});

test("someone nobody comes for is let go with the code for that", async ({ browser }) => {
  const l = await launched();
  const { page } = await openAt(browser, l.startFor(pid()), API_PORTS[0]);
  await toLobby(page);
  await expect(page.getByTestId("stage-lobby")).toBeVisible();
  await waitedFor(l.launchId, 301);
  await expect(page.getByTestId("stage-end")).toBeVisible();
  await expect(page.getByRole("heading", { name: "We couldn't find you a partner" })).toBeVisible();
  await expect(page.getByTestId("completion-code")).toHaveText(l.codes["no-partner"] ?? "");
  // There's nothing left to leave, and a problem can still be reported.
  await expect(page.getByTestId("leave-button")).toHaveCount(0);
  await expect(page.getByTestId("report-button")).toBeVisible();
  await page.getByTestId("completion-link").click();
  await expect(page.getByTestId("recorded-code")).toHaveText(l.codes["no-partner"] ?? "");
});

test("a partner who closes their browser is waited for, and then the one who stayed is let go", async ({
  browser,
}) => {
  const l = await launched();
  const { a, b } = await pair(browser, l);
  await b.context.close();
  await expect(a.page.getByTestId("partner-away")).toContainText(
    "Your partner has lost their connection. Waiting 0:0",
  );
  // Still in the chat while they wait.
  await expect(a.page.getByTestId("stage-activity")).toBeVisible();
  await awayFor(l.launchId, 6);
  await expect(a.page.getByTestId("stage-end")).toBeVisible();
  await expect(a.page.getByRole("heading", { name: "Your partner left the study" })).toBeVisible();
  await expect(a.page.getByTestId("completion-code")).toHaveText(l.codes["partner-left"] ?? "");
  await expect(a.page.getByTestId("partner-away")).toHaveCount(0);

  // The one who went comes back from Prolific to find it over.
  const back = await openAt(browser, l.startFor(await idOf(l, "b")), API_PORTS[0]);
  await expect(back.page.getByRole("heading", { name: "You were away too long" })).toBeVisible();
  await expect(back.page.getByTestId("completion-code")).toHaveText(l.codes.dropped ?? "");
});

/** The Prolific id of whoever holds a seat of the launch's one world. */
async function idOf(l: { launchId: string }, seat: string): Promise<string> {
  const rows = await database.db.execute<{ external_id: string }>(sql`
    select p.external_id from participants p join seats s on s.id = p.seat_id
    where p.launch_id = ${l.launchId} and s.key = ${seat}`);
  return rows[0]?.external_id ?? "";
}

test("a partner who comes back in time carries on, and the strip goes", async ({ browser }) => {
  const l = await launched();
  const { a, b, ben } = await pair(browser, l);
  await a.page.getByTestId("message-input").fill("Still there?");
  await a.page.getByTestId("send-button").click();
  await b.context.close();
  await expect(a.page.getByTestId("partner-away")).toBeVisible();

  const back = await openAt(browser, l.startFor(ben), API_PORTS[0]);
  await expect(back.page.getByTestId("stage-activity")).toBeVisible();
  await expect(back.page.getByTestId("bubble-theirs")).toHaveText("Still there?");
  await expect(a.page.getByTestId("partner-away")).toHaveCount(0);
  await back.page.getByTestId("message-input").fill("Yes, sorry");
  await back.page.getByTestId("send-button").click();
  await expect(a.page.getByTestId("bubble-theirs")).toHaveText("Yes, sorry");
});

test("leaving asks once, and then ends it for both", async ({ browser }) => {
  const l = await launched();
  const { a, b } = await pair(browser, l);
  await a.page.getByTestId("leave-button").click();
  await expect(a.page.getByTestId("leave-dialog")).toBeVisible();
  await a.page.getByTestId("leave-dialog-stay").click();
  await expect(a.page.getByTestId("leave-dialog")).toHaveCount(0);
  await expect(a.page.getByTestId("stage-activity")).toBeVisible();
  await expect(b.page.getByTestId("stage-activity")).toBeVisible();

  await a.page.getByTestId("leave-button").click();
  await a.page.getByTestId("leave-dialog-confirm").click();
  await expect(a.page.getByRole("heading", { name: "You left the study" })).toBeVisible();
  await expect(a.page.getByTestId("completion-code")).toHaveText(l.codes.left ?? "");
  await expect(b.page.getByRole("heading", { name: "Your partner left the study" })).toBeVisible();
  await expect(b.page.getByTestId("completion-code")).toHaveText(l.codes["partner-left"] ?? "");
});

test("a problem is reported from the chat, and the partner sees nothing of it", async ({
  browser,
}) => {
  const l = await launched();
  const { a, b, ada } = await pair(browser, l);
  await a.page.getByTestId("report-button").click();
  await expect(a.page.getByTestId("report-send")).toBeDisabled();
  await a.page.getByTestId("report-text").fill("My partner's messages stopped arriving.");
  await a.page.getByTestId("report-send").click();
  await expect(a.page.getByTestId("report-sent")).toHaveText("Sent. Thank you.");
  await a.page.getByTestId("report-close").click();
  await expect(a.page.getByTestId("report-dialog")).toHaveCount(0);
  await expect(a.page.getByTestId("stage-activity")).toBeVisible();

  const kept = await database.db
    .select({ text: reports.text, stageKey: reports.stageKey, externalId: participants.externalId })
    .from(reports)
    .innerJoin(participants, eq(participants.id, reports.participantId))
    .where(eq(reports.launchId, l.launchId));
  expect(kept).toEqual([
    { text: "My partner's messages stopped arriving.", stageKey: "chat", externalId: ada },
  ]);
  expect(b.received.join("\n")).not.toContain("stopped arriving");
  await expect(b.page.getByTestId("report-dialog")).toHaveCount(0);
});

test("on a phone's width, report and leave are behind one button, and both work", async ({
  browser,
}) => {
  const l = await launched();
  const { page } = await openAt(browser, l.startFor(pid()), API_PORTS[0], {
    width: 390,
    height: 844,
  });
  await toLobby(page);
  await expect(page.getByTestId("stage-lobby")).toBeVisible();
  await expect(page.getByTestId("leave-button")).toHaveCount(0);
  await page.getByTestId("more-button").click();
  await page.getByTestId("report-button").click();
  await expect(page.getByTestId("more-menu")).toHaveCount(0);
  await page.getByTestId("report-text").fill("The page is too small.");
  await page.getByTestId("report-send").click();
  await expect(page.getByTestId("report-sent")).toBeVisible();
  await page.getByTestId("report-close").click();

  await page.getByTestId("more-button").click();
  await page.getByTestId("leave-button").click();
  await page.getByTestId("leave-dialog-confirm").click();
  await expect(page.getByRole("heading", { name: "You left the study" })).toBeVisible();
  // Nothing sideways to scroll to.
  const width = await page.evaluate<number>("document.documentElement.scrollWidth");
  expect(width).toBeLessThanOrEqual(390);
});
