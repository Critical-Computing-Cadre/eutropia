import { startServer } from "@eutropia/api/server";
import { createDb, createWorld, events, importStudy, messages } from "@eutropia/db";
import { testTeam } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { API_PORTS, RESTART_PORT } from "../playwright.config.ts";

const databaseUrl = process.env.E2E_DATABASE_URL ?? "";
const database = createDb(databaseUrl);
test.afterAll(async () => {
  await database.close();
});

/** The pair-chat example, with a half-second hold so the tests are quick. */
async function world() {
  const study = parseStudy({
    name: `pair-chat-${crypto.randomUUID()}`,
    title: "Two people in a chat",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    delay: { kind: "fixed", ms: 500 },
  });
  if (!study.ok) throw new Error(study.problems.join(" "));
  const { versionId } = await importStudy(database.db, study.study, await testTeam(database.db));
  const made = await createWorld(database.db, versionId);
  const link = (role: string) => made.seats.find((seat) => seat.key === role)?.token ?? "";
  return { worldId: made.worldId, link };
}

/** Opens the app in its own browser profile, pointed at one copy of the server. */
async function open(browser: Browser, link: string, apiPort: number): Promise<Page> {
  const context = await browser.newContext();
  await context.addInitScript((url) => {
    (globalThis as { EUTROPIA_SERVER_URL?: string }).EUTROPIA_SERVER_URL = url;
  }, `http://localhost:${apiPort}`);
  const page = await context.newPage();
  await page.goto(`/?link=${link}`);
  await expect(page.getByTestId("message-input")).toBeVisible();
  return page;
}

/** a on the first copy and b on the second. */
async function pair(browser: Browser) {
  const w = await world();
  const a = await open(browser, w.link("a"), API_PORTS[0]);
  const b = await open(browser, w.link("b"), API_PORTS[1]);
  await expect(a.getByTestId("partner-status")).toHaveText("Online");
  await expect(b.getByTestId("partner-status")).toHaveText("Online");
  return { w, a, b };
}

async function say(page: Page, text: string): Promise<void> {
  await page.getByTestId("message-input").fill(text);
  await page.getByTestId("send-button").click();
}

function bubbles(page: Page) {
  return page.getByTestId("message-list").getByTestId(/^bubble-/);
}

test("a message shows for the sender at once and for the partner after the hold", async ({
  browser,
}) => {
  const { a, b } = await pair(browser);
  const started = Date.now();
  await say(a, "hello from a");
  await expect(a.getByText("hello from a")).toBeVisible({ timeout: 400 });
  await expect(b.getByText("hello from a")).toBeVisible({ timeout: 2000 });
  expect(Date.now() - started).toBeGreaterThanOrEqual(500);
  await expect(a.getByTestId("message-input")).toHaveValue("");
});

test("three messages each way arrive in the order sent", async ({ browser }) => {
  const { a, b } = await pair(browser);
  for (const n of [1, 2, 3]) {
    await say(a, `a${n}`);
    await say(b, `b${n}`);
  }
  for (const page of [a, b]) {
    await expect(bubbles(page)).toHaveCount(6, { timeout: 5000 });
    const mine = page === a ? "bubble-mine" : "bubble-theirs";
    await expect(page.getByTestId(mine)).toHaveText(["a1", "a2", "a3"]);
    await expect(page.getByTestId(page === a ? "bubble-theirs" : "bubble-mine")).toHaveText([
      "b1",
      "b2",
      "b3",
    ]);
  }
});

test("pressing Enter sends", async ({ browser }) => {
  const { a, b } = await pair(browser);
  await a.getByTestId("message-input").fill("sent with enter");
  await a.getByTestId("message-input").press("Enter");
  await expect(b.getByText("sent with enter")).toBeVisible({ timeout: 2000 });
});

test("after a reload, earlier messages are there again, once each", async ({ browser }) => {
  const { a, b } = await pair(browser);
  await say(a, "before the reload");
  await say(b, "also before");
  await expect(bubbles(b)).toHaveCount(2, { timeout: 3000 });

  await b.reload();
  await expect(bubbles(b)).toHaveCount(2, { timeout: 3000 });
  await expect(b.getByTestId("bubble-theirs")).toHaveText(["before the reload"]);
  await expect(b.getByTestId("bubble-mine")).toHaveText(["also before"]);
  await b.waitForTimeout(700);
  await expect(bubbles(b)).toHaveCount(2);
});

test("when a server stops and comes back, nothing sent meanwhile is lost or repeated", async ({
  browser,
}) => {
  const w = await world();
  let third = await startServer({ port: RESTART_PORT, databaseUrl });
  const a = await open(browser, w.link("a"), RESTART_PORT);
  const b = await open(browser, w.link("b"), API_PORTS[1]);
  await expect(b.getByTestId("partner-status")).toHaveText("Online");
  await say(b, "before");
  await expect(a.getByText("before")).toBeVisible({ timeout: 3000 });

  await third.close();
  await expect(a.getByTestId("connection")).toHaveText("Reconnecting…", { timeout: 5000 });
  await expect(b.getByTestId("partner-status")).toHaveText("Offline", { timeout: 5000 });
  await say(b, "while away 1");
  await say(b, "while away 2");
  // a writes while cut off. It goes out once the connection is back.
  await say(a, "written while cut off");

  third = await startServer({ port: RESTART_PORT, databaseUrl });
  try {
    await expect(a.getByTestId("bubble-theirs")).toHaveText(
      ["before", "while away 1", "while away 2"],
      { timeout: 20_000 },
    );
    await expect(b.getByText("written while cut off")).toBeVisible({ timeout: 5000 });
    await a.waitForTimeout(700);
    await expect(bubbles(a)).toHaveCount(4);
    await expect(bubbles(b)).toHaveCount(4);
  } finally {
    await third.close();
  }
});

test("the partner sees when someone is typing", async ({ browser }) => {
  const { a, b } = await pair(browser);
  await a.getByTestId("message-input").pressSequentially("thinking");
  await expect(b.getByTestId("partner-status")).toHaveText("Typing…", { timeout: 2000 });
  await a.getByTestId("message-input").fill("");
  await expect(b.getByTestId("partner-status")).toHaveText("Online", { timeout: 2000 });
});

test("emoji and right-to-left text show the same on both sides", async ({ browser }) => {
  const { a, b } = await pair(browser);
  const text = "👨‍👩‍👧 🇨🇦 مرحبا بالعالم";
  await say(a, text);
  await expect(a.getByTestId("bubble-mine")).toHaveText([text]);
  await expect(b.getByTestId("bubble-theirs")).toHaveText([text], { timeout: 2000 });
});

test("a 20,000-character message shows whole on both sides", async ({ browser }) => {
  const { a, b } = await pair(browser);
  const start = "👨‍👩‍👧 🇨🇦 مرحبا بالعالم ";
  const text = start + "é".repeat(20_000 - start.length);
  await say(a, text);
  await expect(a.getByTestId("bubble-mine")).toHaveText([text]);
  await expect(b.getByTestId("bubble-theirs")).toHaveText([text], { timeout: 3000 });
});

test("a link that isn't real gets one plain sentence", async ({ browser }) => {
  const context = await browser.newContext();
  await context.addInitScript((url) => {
    (globalThis as { EUTROPIA_SERVER_URL?: string }).EUTROPIA_SERVER_URL = url;
  }, `http://localhost:${API_PORTS[0]}`);
  const page = await context.newPage();
  await page.goto("/?link=made-up");
  await expect(page.getByTestId("notice")).toHaveText(
    "This link doesn't work. Check it and try again.",
  );
  await page.goto("/");
  await expect(page.getByTestId("notice")).toHaveText("This page needs a link from the study.");
});

test("every message is in the log, and its words are not", async ({ browser }) => {
  const { w, a, b } = await pair(browser);
  const secret = `secret-${crypto.randomUUID()}`;
  await say(a, secret);
  await say(b, "a reply");
  await expect(bubbles(a)).toHaveCount(2, { timeout: 3000 });

  const logged = await database.db.select().from(events).where(eq(events.worldId, w.worldId));
  expect(logged.filter((event) => event.type === "message.sent")).toHaveLength(2);
  expect(JSON.stringify(logged)).not.toContain(secret);
  const stored = await database.db.select({ text: messages.text }).from(messages);
  expect(stored.map((message) => message.text)).toContain(secret);
});
