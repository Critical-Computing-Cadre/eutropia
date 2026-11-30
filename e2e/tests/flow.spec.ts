import { mkdirSync } from "node:fs";
import path from "node:path";
import { startServer } from "@eutropia/api/server";
import { answers, createDb, createWorld, events, importStudy } from "@eutropia/db";
import { testTeam } from "@eutropia/db/testing";
import { loadStudy } from "@eutropia/study-files";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import { API_PORTS, RESTART_PORT, SURVEY_PORT } from "../playwright.config.ts";

const databaseUrl = process.env.E2E_DATABASE_URL ?? "";
const database = createDb(databaseUrl);
test.afterAll(async () => {
  await database.close();
});

/** Set SHOTS to a folder to keep a picture of each screen, for looking at by eye. */
const shots = process.env.SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
}

/**
 * The day-out example with a chat of a few seconds, the stand-in survey, a label on the channel,
 * and the timer off for seat b.
 */
async function world(seconds: number) {
  const folder = path.resolve(import.meta.dirname, "../../studies/examples/day-out");
  const loaded = await loadStudy(folder);
  if (!loaded.ok) throw new Error(loaded.problems.join(" "));
  const study = loaded.study;
  const { versionId } = await importStudy(
    database.db,
    {
      ...study,
      name: `day-out-${crypto.randomUUID()}`,
      seats: [
        { key: "a", name: null, features: {} },
        { key: "b", name: "Alex", features: { timer: false } },
      ],
      channels: [{ key: "main", label: "Suggested reply" }],
      flow: study.flow.map((stage) => {
        if (stage.step === "activity") return { ...stage, seconds };
        if (stage.step === "link") {
          const url = `http://localhost:${SURVEY_PORT}/?seat={seat}&world={world}&return={return}`;
          return { ...stage, url };
        }
        return stage;
      }),
    },
    await testTeam(database.db),
  );
  const made = await createWorld(database.db, versionId);
  const seat = (role: string) => {
    const found = made.seats.find((candidate) => candidate.key === role);
    if (!found) throw new Error(`This world has no seat ${role}.`);
    return found;
  };
  return { worldId: made.worldId, seat };
}

/** Opens the app in its own browser profile, pointed at one copy of the server. */
async function open(
  browser: Browser,
  link: string,
  apiPort: number,
  viewport = { width: 1280, height: 800 },
) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript((url) => {
    (globalThis as { EUTROPIA_SERVER_URL?: string }).EUTROPIA_SERVER_URL = url;
  }, `http://localhost:${apiPort}`);
  const page = await context.newPage();
  // Everything the server sent this browser, to check what a seat could have seen.
  const received: string[] = [];
  page.on("websocket", (socket) => {
    socket.on("framereceived", (frame) => received.push(String(frame.payload)));
  });
  await page.goto(`/?link=${link}`);
  await expect(page.getByTestId("stage-page")).toBeVisible();
  return { page, received };
}

async function pick(page: Page, question: string, value: string | number): Promise<void> {
  await page.getByTestId(`option-${question}-${value}`).click();
}

const next = (page: Page) => page.getByTestId("continue-button").click();

/** From the welcome page to the chat's doorstep. */
async function toChat(page: Page): Promise<void> {
  await next(page);
  await expect(page.getByTestId("stage-questions")).toBeVisible();
  await pick(page, "often", 3);
  await pick(page, "weather", "in");
  await next(page);
}

test("two people go through a whole session", async ({ browser }) => {
  const w = await world(10);
  const { page: a } = await open(browser, w.seat("a").token, API_PORTS[0]);
  const { page: b, received } = await open(browser, w.seat("b").token, API_PORTS[1], {
    width: 390,
    height: 844,
  });

  // A page.
  await expect(a.getByRole("heading", { name: "Plan a day out" }).last()).toBeVisible();
  await expect(a.getByTestId("step")).toHaveText("Step 1 of 6");
  await expect(a.getByTestId("continue-button")).toHaveText("Start");
  await shot(a, "1-page");
  await shot(b, "1-page-phone");

  // One arrives at the chat first, and waits.
  await toChat(a);
  await expect(a.getByTestId("stage-waiting")).toBeVisible();
  await shot(a, "3-waiting");

  // The other can't get past questions with nothing answered.
  await next(b);
  await next(b);
  await expect(b.getByTestId("needs-answer")).toHaveText("Questions 1 and 2 still need an answer.");
  await pick(b, "often", 5);
  await expect(b.getByTestId("needs-answer")).toHaveText("Question 2 still needs an answer.");
  await shot(b, "2-questions-phone");
  await pick(b, "weather", "out");
  await next(b);

  // The chat starts for both.
  await expect(a.getByTestId("stage-activity")).toBeVisible({ timeout: 3000 });
  await expect(b.getByTestId("stage-activity")).toBeVisible({ timeout: 3000 });
  await expect(a.getByTestId("timer")).toHaveText(/^0:(10|0\d) left$/);
  // b has the timer off: none on screen, and (below) none ever sent.
  await expect(b.getByTestId("timer")).toHaveCount(0);
  // The study named seat b, and didn't name seat a.
  await expect(a.getByText("Alex")).toBeVisible();
  await expect(b.getByText("Your partner")).toBeVisible();

  await a.getByTestId("message-input").fill("The museum, then?");
  await a.getByTestId("send-button").click();
  await expect(b.getByTestId("bubble-theirs")).toHaveText("The museum, then?");
  await expect(a.getByTestId("message-label")).toHaveText("Suggested reply");
  await expect(b.getByTestId("message-label")).toHaveText("Suggested reply");
  await b.getByTestId("message-input").fill("Yes, and the aquarium");
  await b.getByTestId("message-input").press("Enter");
  await expect(a.getByTestId("bubble-theirs")).toHaveText("Yes, and the aquarium");
  await shot(a, "4-chat");
  await shot(b, "4-chat-phone");

  // Nobody touches anything. Both are moved on, at the same moment.
  const arrived = async (page: Page) => {
    await expect(page.getByTestId("stage-questions")).toBeVisible({ timeout: 15_000 });
    return Date.now();
  };
  const [atA, atB] = await Promise.all([arrived(a), arrived(b)]);
  expect(Math.abs(atA - atB)).toBeLessThan(1000);
  await expect(a.getByTestId("step")).toHaveText("Step 4 of 6");

  // Reloading doesn't lose someone's place.
  await b.reload();
  await expect(b.getByTestId("stage-questions")).toBeVisible();
  await expect(b.getByText("About the conversation")).toBeVisible();

  // The last questions, with one left out that's allowed to be.
  await pick(a, "enjoy", 6);
  await pick(a, "agreed", "yes");
  await shot(a, "5-questions");
  await next(a);

  // Out to the survey, with the ids, and back.
  await expect(a.getByTestId("stage-link")).toBeVisible();
  await shot(a, "6-link");
  await next(a);
  await expect(a.locator("#seat")).toHaveText(w.seat("a").seatId);
  await expect(a.locator("#world")).toHaveText(w.worldId);
  await a.locator("#finish").click();
  await expect(a.getByTestId("stage-end")).toBeVisible();
  await expect(a.getByRole("heading", { name: "Thank you" })).toBeVisible();
  await shot(a, "7-end");

  // What was kept: the answers in their own table, and the trip out in the log.
  const kept = await database.db
    .select()
    .from(answers)
    .where(eq(answers.seatId, w.seat("a").seatId));
  expect(kept.map((row) => `${row.stageKey}.${row.questionKey}=${row.value}`).sort()).toEqual([
    "after.agreed=yes",
    "after.enjoy=6",
    "before.often=3",
    "before.weather=in",
  ]);
  const opened = await database.db
    .select()
    .from(events)
    .where(and(eq(events.seatId, w.seat("a").seatId), eq(events.type, "link.opened")));
  expect(opened).toHaveLength(1);

  // Seat b was never sent when the chat would end, in any message.
  const ends = received.join("\n").match(/"endsAt":"[^"]*"/g);
  expect(ends).toBeNull();
  expect(received.join("\n")).toContain('"endsAt":null');
});

test("a chat still ends on time when a server restarts in the middle of it", async ({
  browser,
}) => {
  const w = await world(8);
  let third = await startServer({ port: RESTART_PORT, databaseUrl });
  try {
    const { page: a } = await open(browser, w.seat("a").token, RESTART_PORT);
    const { page: b } = await open(browser, w.seat("b").token, API_PORTS[1]);
    await toChat(a);
    await toChat(b);
    await expect(a.getByTestId("stage-activity")).toBeVisible({ timeout: 3000 });
    const started = Date.now();

    await third.close();
    await expect(a.getByTestId("connection")).toHaveText("Reconnecting…", { timeout: 5000 });
    third = await startServer({ port: RESTART_PORT, databaseUrl });

    // b, on a copy that stayed up, is moved on when the eight seconds are up.
    await expect(b.getByTestId("stage-questions")).toBeVisible({ timeout: 12_000 });
    const took = Date.now() - started;
    expect(took).toBeGreaterThan(6500);
    expect(took).toBeLessThan(9500);
    // a finds its way back, and to the same place.
    await expect(a.getByTestId("stage-questions")).toBeVisible({ timeout: 20_000 });
  } finally {
    await third.close();
  }
});
