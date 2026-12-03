import { createDb, createWorld, importStudy } from "@eutropia/db";
import { testTeam } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { expect, type Page, test } from "@playwright/test";
import { API_PORTS } from "../playwright.config.ts";
import { openAt } from "./shared.ts";

const database = createDb(process.env.E2E_DATABASE_URL ?? "");
test.afterAll(async () => {
  await database.close();
});

const KEYS = ["first", "second", "third", "fourth", "fifth", "sixth"];

/** A page of 0-to-100 sliders, long enough to scroll on a phone. */
async function sliders() {
  const checked = parseStudy({
    name: `sliders-${crypto.randomUUID()}`,
    title: "Sliders",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    flow: [
      {
        key: "how",
        step: "questions",
        title: "How much",
        questions: KEYS.map((key) => ({
          key,
          kind: "number",
          text: `How much, the ${key} time?`,
          min: 0,
          max: 100,
        })),
      },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const { versionId } = await importStudy(database.db, checked.study, await testTeam(database.db));
  const made = await createWorld(database.db, versionId);
  const seat = made.seats.find((candidate) => candidate.key === "a");
  if (!seat) throw new Error("expected seat a");
  return seat.token;
}

/** A finger on the screen, moved in steps from one point to another, as a phone sends it. */
async function swipe(page: Page, from: [number, number], to: [number, number]) {
  const cdp = await page.context().newCDPSession(page);
  const point = (share: number) => ({
    x: from[0] + (to[0] - from[0]) * share,
    y: from[1] + (to[1] - from[1]) * share,
  });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(0)] });
  for (let step = 1; step <= 10; step++) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [point(step / 10)],
    });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

/** How far the page of questions has scrolled. */
const scrolled = (page: Page) =>
  page.getByTestId("stage-questions").evaluate((card) => {
    for (let at = card.parentElement; at; at = at.parentElement) {
      if (at.scrollTop > 0) return at.scrollTop;
    }
    return 0;
  });

test("on a phone, a swipe up that starts on a slider scrolls the page and answers nothing", async ({
  browser,
}) => {
  const token = await sliders();
  const { page } = await openAt(
    browser,
    `/?link=${token}`,
    API_PORTS[0],
    { width: 390, height: 664 },
    true,
  );
  await expect(page.getByTestId("stage-questions")).toBeVisible();
  const track = page.getByTestId("slider-second");
  const box = await track.boundingBox();
  if (!box) throw new Error("expected the slider on screen");
  const middle = box.y + box.height / 2;

  // Up the page, starting on the track a little way along.
  await swipe(page, [box.x + box.width * 0.3, middle], [box.x + box.width * 0.32, middle - 250]);
  await expect.poll(() => scrolled(page)).toBeGreaterThan(0);
  for (const key of KEYS) await expect(page.getByTestId(`number-${key}-value`)).toHaveText("—");

  // A tap sets the value where it lands.
  const now = await track.boundingBox();
  if (!now) throw new Error("expected the slider on screen");
  await page.touchscreen.tap(now.x + now.width * 0.3, now.y + now.height / 2);
  await expect(page.getByTestId("number-second-value")).toHaveText(/^(29|30|31)$/);

  // A slide across moves it.
  await swipe(
    page,
    [now.x + now.width * 0.3, now.y + now.height / 2],
    [now.x + now.width * 0.8, now.y + now.height / 2],
  );
  await expect(page.getByTestId("number-second-value")).toHaveText(/^(79|80|81)$/);
  for (const key of KEYS.filter((key) => key !== "second")) {
    await expect(page.getByTestId(`number-${key}-value`)).toHaveText("—");
  }
});
