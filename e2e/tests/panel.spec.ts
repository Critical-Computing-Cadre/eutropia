import path from "node:path";
import { importStudy, launchStudy } from "@eutropia/db";
import { testTeam } from "@eutropia/db/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { type Browser, expect, test } from "@playwright/test";
import { API_PORTS, APP_PORT, PANEL_PORT } from "../playwright.config.ts";
import { next, openAt, pick, shot } from "./shared.ts";
import { testDatabase } from "./verdict.ts";

// The India site's example, recruiting by a panel's link (ADR 40), on a phone-sized screen.

const database = testDatabase();
const panel = `http://localhost:${PANEL_PORT}`;
const PHONE = { width: 360, height: 740 };

/**
 * group-verdict-in, shortened to its pages and questions: the rounds and their design are the
 * verdict test's. It sends people back to the stand-in panel when they finish or decline.
 */
async function launched() {
  const folder = path.resolve(import.meta.dirname, "../../studies/examples/group-verdict-in");
  const loaded = await loadStudy(folder);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const checked = parseStudy({
    ...loaded.study,
    name: `panel-${crypto.randomUUID()}`,
    design: undefined,
    // The loaded flow has its rounds written out, as round-1, belief-1 and so on.
    flow: loaded.study.flow.filter((stage) => !/^(round|belief)-\d+$/.test(stage.key)),
    recruit: {
      from: "link",
      links: {
        finished: `${panel}/return/complete?uid={id}`,
        declined: `${panel}/return/screenout?uid={id}`,
      },
    },
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(
    database.db,
    checked.study,
    await testTeam(database.db),
    loaded.media,
  );
  const launch = await launchStudy(database.db, { ...version, by: "a browser test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  const link = `http://localhost:${APP_PORT}/?study=${launch.code}`;
  return {
    link,
    /** Where the panel would send this person: the stand-in adds `id=`. */
    startFor: (id: string) =>
      `${panel}/start?to=${encodeURIComponent(link)}&id=${encodeURIComponent(id)}`,
  };
}

async function arrive(browser: Browser, start: string) {
  const { page } = await openAt(browser, start, API_PORTS[0], PHONE, true);
  await expect(page.getByTestId("stage-page")).toBeVisible();
  return page;
}

test("someone from a panel finishes, and Continue takes them to the panel's link for finishing", async ({
  browser,
}) => {
  const id = `panel-${crypto.randomUUID()}`;
  const l = await launched();
  const page = await arrive(browser, l.startFor(id));
  expect(new URL(page.url()).searchParams.get("id")).toBe(id);

  await next(page);
  await pick(page, "chatbot-use", "weekly");
  await pick(page, "trust-ai", 4);
  await next(page);
  await pick(page, "groups-real", "unsure");
  await next(page);
  await next(page); // the debrief
  await expect(page.getByTestId("stage-end")).toBeVisible();
  await expect(page.getByTestId("completion-code")).toHaveCount(0);
  await expect(page.getByTestId("return-submission")).toHaveCount(0);
  const button = page.getByTestId("completion-link");
  await expect(button).toHaveText("Aage badhein");
  await shot(page, "panel-end-hi-Latn");
  await button.click();
  await expect(page.getByTestId("returned")).toHaveText(`/return/complete?uid=${id}`);
});

test("someone who declines goes to the panel's screen-out link", async ({ browser }) => {
  const id = `panel-${crypto.randomUUID()}`;
  const page = await arrive(browser, (await launched()).startFor(id));
  await page.getByTestId("decline").click();
  await page.getByTestId("decline-dialog-confirm").click();
  await expect(page.getByTestId("stage-end")).toBeVisible();
  await page.getByTestId("completion-link").click();
  await expect(page.getByTestId("returned")).toHaveText(`/return/screenout?uid=${id}`);
});

test("the study's link with no id says to open it from the link they were sent", async ({
  browser,
}) => {
  const { page } = await openAt(browser, (await launched()).link, API_PORTS[0], PHONE, true);
  await expect(page.getByText("Please open this study from the link you were sent.")).toBeVisible();
});
