import path from "node:path";
import { blockIds, createDb, importStudy, launchStudy, participants } from "@eutropia/db";
import { testTeam } from "@eutropia/db/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { type Browser, expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { API_PORTS, APP_PORT, PROLIFIC_PORT, SURVEY_PORT } from "../playwright.config.ts";
import { next, openAt, pick, toChat } from "./shared.ts";

const databaseUrl = process.env.E2E_DATABASE_URL ?? "";
const database = createDb(databaseUrl);
test.afterAll(async () => {
  await database.close();
});

const prolific = `http://localhost:${PROLIFIC_PORT}`;

/**
 * The day-out example, taking its people from Prolific, with a chat of a few seconds and the
 * stand-in survey, which is passed the person's Prolific id.
 */
async function launched(seconds: number) {
  const folder = path.resolve(import.meta.dirname, "../../studies/examples/day-out");
  const loaded = await loadStudy(folder);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const checked = parseStudy({
    ...loaded.study,
    name: `day-out-${crypto.randomUUID()}`,
    recruit: { from: "prolific" },
    flow: loaded.study.flow.map((stage) => {
      if (stage.step === "activity") return { ...stage, seconds };
      if (stage.step === "link") {
        const url = `http://localhost:${SURVEY_PORT}/?seat={seat}&world={world}&PROLIFIC_PID={externalId}&return={return}`;
        return { ...stage, url };
      }
      return stage;
    }),
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const teamId = await testTeam(database.db);
  const version = await importStudy(database.db, checked.study, teamId);
  const launch = await launchStudy(database.db, { ...version, by: "a browser test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  const link = `http://localhost:${APP_PORT}/?study=${launch.code}`;
  /** Where Prolific would send this person: the stand-in adds the ids, as Prolific does. */
  const startFor = (pid: string) =>
    `${prolific}/start?to=${encodeURIComponent(link)}&pid=${encodeURIComponent(pid)}`;
  return { ...version, ...launch, teamId, link, startFor };
}

const pid = () => `pid-${crypto.randomUUID()}`;

/** Comes from the stand-in, as someone recruited would, and waits for the first page. */
async function arrive(browser: Browser, start: string, apiPort: number) {
  const opened = await openAt(browser, start, apiPort);
  await expect(opened.page.getByTestId("stage-page")).toBeVisible();
  return opened;
}

test("two people come from Prolific, finish, and each hand back the code for finishing", async ({
  browser,
}) => {
  const l = await launched(6);
  const [ada, ben] = [pid(), pid()];
  const first = await arrive(browser, l.startFor(ada), API_PORTS[0]);
  const second = await arrive(browser, l.startFor(ben), API_PORTS[1]);
  const [a, b] = [first.page, second.page];
  expect(new URL(a.url()).searchParams.get("PROLIFIC_PID")).toBe(ada);

  await toChat(a);
  await toChat(b);
  await expect(a.getByTestId("stage-activity")).toBeVisible({ timeout: 3000 });
  await a.getByTestId("message-input").fill("The museum, then?");
  await a.getByTestId("send-button").click();
  await expect(b.getByTestId("bubble-theirs")).toHaveText("The museum, then?");

  // The same person opens Prolific's link in another browser, which has kept nothing.
  const other = await openAt(browser, l.startFor(ben), API_PORTS[0]);
  await expect(other.page.getByTestId("stage-activity")).toBeVisible();
  await expect(other.page.getByTestId("bubble-theirs")).toHaveText("The museum, then?");
  expect(await database.db.$count(participants, eq(participants.launchId, l.launchId))).toBe(2);
  await other.context.close();

  for (const page of [a, b]) {
    await expect(page.getByTestId("stage-questions")).toBeVisible({ timeout: 15_000 });
    await pick(page, "enjoy", 6);
    await pick(page, "agreed", "yes");
    await next(page);
    await expect(page.getByTestId("stage-link")).toBeVisible();
  }

  // One goes out to the survey, which is told who they are, and comes back by the study's link.
  await next(a);
  await expect(a.locator("#who")).toHaveText(ada);
  const back = new URL(a.url()).searchParams.get("return") ?? "";
  expect(back).toContain(`study=${l.code}`);
  expect(back).toContain(`PROLIFIC_PID=${ada}`);
  expect(back).not.toContain("link=");
  await a.locator("#finish").click();
  await expect(a.getByTestId("stage-end")).toBeVisible();
  // The other is sent on without a survey, by the testing door a survey's last page uses.
  await b.goto(`${b.url()}&back=survey`);
  await expect(b.getByTestId("stage-end")).toBeVisible();

  // No code reached either browser before the end.
  const codes = Object.values(l.codes);
  expect(codes).toHaveLength(6);
  for (const { received } of [first, second]) {
    const firstEnd = received.findIndex((frame) => frame.includes('"kind":"end"'));
    expect(firstEnd).toBeGreaterThan(0);
    for (const code of codes) expect(received.slice(0, firstEnd).join("\n")).not.toContain(code);
    expect(received.join("\n")).not.toContain(l.codes.declined);
  }

  for (const [page, who] of [
    [a, ada],
    [b, ben],
  ] as const) {
    await expect(page.getByTestId("completion-code")).toHaveText(l.codes.finished ?? "");
    await page.getByTestId("completion-link").click();
    await expect(page.getByTestId("recorded")).toBeVisible();
    await expect(page.getByTestId("recorded-code")).toHaveText(l.codes.finished ?? "");
    await expect(page.getByTestId("recorded-pid")).toHaveText(who);
  }
});

test("someone who declines at the start hands back the code for declining", async ({ browser }) => {
  const l = await launched(30);
  const { page, received } = await arrive(browser, l.startFor(pid()), API_PORTS[0]);
  await expect(page.getByTestId("decline")).toHaveText("I don't want to take part");
  // It asks once, and going back changes nothing.
  await page.getByTestId("decline").click();
  await page.getByTestId("decline-dialog-stay").click();
  await expect(page.getByTestId("stage-page")).toBeVisible();
  await page.getByTestId("decline").click();
  await expect(page.getByTestId("decline-dialog-confirm")).toHaveText("I don't want to take part");
  await page.getByTestId("decline-dialog-confirm").click();
  await expect(page.getByTestId("stage-end")).toBeVisible();
  await expect(page.getByRole("heading", { name: "You chose not to take part" })).toBeVisible();
  await expect(page.getByTestId("completion-code")).toHaveText(l.codes.declined ?? "");
  expect(received.join("\n")).not.toContain(l.codes.finished);

  // A reload doesn't undo it.
  await page.reload();
  await expect(page.getByTestId("completion-code")).toHaveText(l.codes.declined ?? "");
  await page.getByTestId("completion-link").click();
  await expect(page.getByTestId("recorded-code")).toHaveText(l.codes.declined ?? "");
});

test("a blocked id is turned away, and the study's bare link asks for Prolific", async ({
  browser,
}) => {
  const l = await launched(30);
  const blocked = pid();
  await blockIds(database.db, { teamId: l.teamId, source: "prolific", ids: [blocked] });
  const turnedAway = await openAt(browser, l.startFor(blocked), API_PORTS[0]);
  await expect(turnedAway.page.getByTestId("study-not-eligible")).toHaveText(
    "You can't take part in this study. Please return your submission on Prolific.",
  );
  const bare = await openAt(browser, l.link, API_PORTS[1]);
  await expect(bare.page.getByTestId("study-no-id")).toHaveText(
    "Please open this study from Prolific.",
  );
  expect(await database.db.$count(participants, eq(participants.launchId, l.launchId))).toBe(0);
});
