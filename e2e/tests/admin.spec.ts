import { addResearcherToTeam, setUpTeam } from "@eutropia/accounts";
import { createDb, importStudy, launchStudy } from "@eutropia/db";
import { parseStudy } from "@eutropia/study-files";
import { expect, type Page, test } from "@playwright/test";
import { unzipSync } from "fflate";
import { ADMIN_PORT, API_PORTS, APP_PORT } from "../playwright.config.ts";
import { openAt } from "./shared.ts";

const database = createDb(process.env.E2E_DATABASE_URL ?? "");
test.afterAll(async () => {
  await database.close();
});

const monitorAt = `http://localhost:${ADMIN_PORT}/monitor/`;

async function signIn(page: Page, email: string, password: string) {
  await page.goto(monitorAt);
  await page.getByTestId("email-input").fill(email);
  await page.getByTestId("password-input").fill(password);
  await page.getByTestId("sign-in-button").click();
}

test("a researcher watches a launch fill and finish, and downloads its export", async ({
  browser,
  page,
}) => {
  // A 12-second chat, two refreshes of the monitor, and two sign-ins.
  test.setTimeout(120_000);
  const slug = `lab-${crypto.randomUUID().slice(0, 8)}`;
  const team = await setUpTeam(database.db, {
    teamName: "The monitor lab",
    slug,
    email: `ada-${slug}@example.org`,
    name: "Ada",
  });
  const viewer = await addResearcherToTeam(database.db, {
    teamSlug: slug,
    email: `vic-${slug}@example.org`,
    name: "Vic",
    role: "viewer",
  });
  if (viewer.status !== "added") throw new Error("expected a viewer");
  const checked = parseStudy({
    name: "watched",
    title: "A watched study",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    flow: [
      { key: "lobby", step: "lobby" },
      { key: "chat", step: "activity", channel: "main", seconds: 12, start: "together" },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(database.db, checked.study, team.teamId);
  const launch = await launchStudy(database.db, { ...version, by: "a browser test" });
  if (launch.status !== "launched") throw new Error("expected a launch");

  await signIn(page, `ada-${slug}@example.org`, team.password ?? "");
  await expect(page.getByTestId("launch-title")).toHaveText(/A watched study/);
  await expect(page.getByTestId("launch-link")).toHaveText(
    `${monitorAt.replace("/monitor/", "")}/?study=${launch.code}`,
  );
  await expect(page.getByTestId("count-lobby")).toHaveText("0");

  const link = `http://localhost:${APP_PORT}/?study=${launch.code}`;
  await openAt(browser, link, API_PORTS[0]);
  await expect(page.getByTestId("count-lobby")).toHaveText("1", { timeout: 10_000 });
  await openAt(browser, link, API_PORTS[1]);
  await expect(page.getByTestId("world-row")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("count-in-worlds")).toHaveText("2");
  await expect(page.getByTestId("ending-finished")).toHaveText("2", { timeout: 30_000 });

  const download = page.waitForEvent("download");
  await page.getByTestId("export-button").click();
  const zipped = await (await download).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of zipped) chunks.push(chunk as Buffer);
  const files = unzipSync(new Uint8Array(Buffer.concat(chunks)));
  expect(Object.keys(files)).toContain("codebook.md");

  await page.getByTestId("sign-out-button").click();
  await expect(page.getByTestId("sign-in-button")).toBeVisible();
  await signIn(page, `vic-${slug}@example.org`, viewer.password ?? "");
  await expect(page.getByTestId("launch-title")).toHaveText(/A watched study/);
  await expect(page.getByTestId("export-button")).toHaveCount(0);
});

test("a wrong password is refused, and says so", async ({ page }) => {
  await signIn(page, "nobody@example.org", "wrong");
  await expect(page.getByTestId("sign-in-error")).toBeVisible();
});
