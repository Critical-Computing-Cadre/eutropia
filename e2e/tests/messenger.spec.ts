import type { StudyDefinition } from "@eutropia/core";
import { exportStudy, readCsv } from "@eutropia/study-export";
import { expect, type Page, test } from "@playwright/test";
import { API_PORTS, APP_PORT } from "../playwright.config.ts";
import { next, openAt, pick, shot } from "./shared.ts";
import { launched, testDatabase } from "./verdict.ts";

const database = testDatabase();

/** group-verdict in the Messenger look, with made-up chats and a scene before the members. */
function inMessenger(study: StudyDefinition): StudyDefinition {
  return {
    ...study,
    platform: { ...study.platform, template: "messenger" },
    chats: [
      { key: "family", name: "Family ❤️", last: "Mummy: Khana kha liya?", time: "6:12 pm" },
      { key: "office", name: "Office", last: "Meeting moved to 3", time: "Yesterday" },
    ],
    scripts: Object.fromEntries(
      Object.entries(study.scripts ?? {}).map(([name, script]) => [
        name,
        {
          ...script,
          unread: 2,
          before: [{ date: "Today" }, { system: `${script.cast.m1?.name} added you` }],
        },
      ]),
    ),
  };
}

/** Into round 1's chat list, past consent and the first questions, on a phone. */
async function toTheList(
  browser: Parameters<typeof openAt>[0],
  viewport = { width: 390, height: 844 },
) {
  const { studyId, code } = await launched(
    database,
    "group-verdict",
    { row: "a", source: "ai" },
    inMessenger,
  );
  const { page } = await openAt(
    browser,
    `http://localhost:${APP_PORT}/?study=${code}`,
    API_PORTS[0],
    viewport,
    true,
  );
  await next(page);
  await pick(page, "chatbot-use", "weekly");
  await pick(page, "trust-ai", 4);
  await next(page);
  await expect(page.getByTestId("stage-chats")).toBeVisible({ timeout: 25_000 });
  return { page, studyId };
}

/** The events of one type in the export. */
async function eventsOf(studyId: string, type: string) {
  const files = await exportStudy(database.db, studyId, { by: "a browser test" });
  return readCsv(files.get("events.csv") ?? "")
    .filter((row) => row.type === type)
    .map((row) => JSON.parse(row.payload ?? "{}") as Record<string, unknown>);
}

/** Whether an element is wholly inside the window. */
const inView = (page: Page, id: string) =>
  page
    .getByTestId(id)
    .last()
    .evaluate((element) => {
      const box = element.getBoundingClientRect();
      const height = element.ownerDocument.defaultView?.innerHeight ?? 0;
      return box.top >= 0 && box.bottom <= height;
    });

test("the chat list has the group on top with its unread count, and other chats that open nothing", async ({
  browser,
}) => {
  const { page, studyId } = await toTheList(browser);
  await expect(page.getByTestId("chat-row")).toContainText("Cousins");
  await expect(page.getByTestId("chat-unread")).toHaveText("2");
  await expect(page.getByTestId("chat-other-family")).toContainText("Mummy: Khana kha liya?");
  await expect(page.getByTestId("chat-other-office")).toContainText("Yesterday");
  // No timer and no bar: it looks like a phone's chat list.
  await expect(page.getByTestId("timer")).toHaveCount(0);
  await shot(page, "messenger-chats");
  await page.getByTestId("chat-other-family").click();
  await expect(page.getByTestId("stage-chats")).toBeVisible();
  await expect
    .poll(() => eventsOf(studyId, "chat.tapped"))
    .toEqual([{ stage: "round-1", chat: "family" }]);
});

test("the group chat names its members, groups a member's run, and sets the scene", async ({
  browser,
}) => {
  const { page, studyId } = await toTheList(browser);
  await page.getByTestId("chat-row").click();
  await expect(page.getByTestId("stage-activity")).toBeVisible();
  await expect(page.getByTestId("group-name")).toHaveText("Cousins");
  await expect(page.getByTestId("group-members")).toHaveText("Maya, Jordan, Sam, You");
  await expect(page.getByTestId("chip-date")).toHaveText("Today");
  await expect(page.getByTestId("system-line")).toHaveText("Maya added you");
  // By the question: Maya, Jordan, Sam twice (words, then the screenshot), Maya, Jordan. Five
  // runs, so five names and five avatars, though six bubbles.
  await expect(page.getByTestId("quick-replies")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("bubble-theirs")).toHaveCount(6);
  await expect(page.getByTestId("member-name")).toHaveCount(5);
  await expect(page.getByTestId("member-avatar")).toHaveCount(5);
  await expect(page.getByTestId("bubble-time").first()).toHaveText(/^\d{1,2}:\d\d [ap]m$/);
  await shot(page, "messenger-group");

  // Calls aren't available, and the person is told so for a moment.
  await page.getByTestId("call-video").click();
  await expect(page.getByTestId("call-notice")).toHaveText("Calling isn't available right now");
  await expect(page.getByTestId("call-notice")).toBeHidden({ timeout: 4000 });
  await page.getByTestId("call-voice").click();
  await expect
    .poll(() => eventsOf(studyId, "call.tapped"))
    .toEqual([
      { stage: "round-1", kind: "video" },
      { stage: "round-1", kind: "voice" },
    ]);

  // The send button shows only when there's something to send.
  await expect(page.getByTestId("send-button")).toBeHidden();
  await page.getByTestId("message-input").fill("no, check it first");
  await expect(page.getByTestId("send-button")).toBeVisible();
  // Report and Leave are under the menu, as an app's would be.
  await page.getByTestId("chat-menu").click();
  await expect(page.getByTestId("report-button")).toBeVisible();
});

test("with the keyboard up, the message box and the newest line stay in view", async ({
  browser,
}) => {
  const { page } = await toTheList(browser);
  await page.getByTestId("chat-row").click();
  await expect(page.getByTestId("quick-replies")).toBeVisible({ timeout: 15_000 });
  // A phone's keyboard takes about half the screen.
  await page.setViewportSize({ width: 390, height: 420 });
  await page.getByTestId("message-input").focus();
  await expect.poll(() => inView(page, "message-input")).toBe(true);
  await expect.poll(() => inView(page, "bubble-theirs")).toBe(true);
  await expect.poll(() => inView(page, "group-name")).toBe(true);
});

test("scrolled up, new lines don't move the chat, and a count says how many came", async ({
  browser,
}) => {
  // A short screen, so the members' lines more than fill it.
  const { page } = await toTheList(browser, { width: 390, height: 460 });
  await page.getByTestId("chat-row").click();
  await expect(page.getByTestId("bubble-theirs")).toHaveCount(4, { timeout: 15_000 });
  // The element that scrolls: the list's own, or the first inside it that's taller than it shows.
  const scroller = `(() => {
    let at = document.querySelector('[data-testid="message-list"]');
    while (at && at.scrollHeight <= at.clientHeight) at = at.firstElementChild;
    return at;
  })()`;
  const scrolled = () => page.evaluate<number>(`${scroller}?.scrollTop ?? 0`);
  await page.evaluate(`${scroller}?.scrollTo({ top: 0 })`);
  await expect.poll(scrolled).toBe(0);
  await expect(page.getByTestId("unread-line")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("jump-button")).toContainText(/\d/);
  expect(await scrolled()).toBe(0);
  await shot(page, "messenger-unread");
  await page.getByTestId("jump-button").click();
  await expect(page.getByTestId("jump-button")).toBeHidden();
  await expect.poll(() => inView(page, "bubble-theirs")).toBe(true);
});

test("the person's message gets two ticks when the group has it, and turns read when the script says", async ({
  browser,
}) => {
  const { page } = await toTheList(browser);
  await page.getByTestId("chat-row").click();
  await page.getByTestId("message-input").fill("who sent this first?");
  await page.getByTestId("send-button").click();
  const ticks = page.getByTestId("bubble-mine").getByTestId("ticks");
  // The example has no delay, so it reaches the members at once; they read it five seconds on.
  await expect(ticks).toHaveAttribute("aria-label", "Delivered");
  await expect(ticks).toHaveAttribute("aria-label", "Read", { timeout: 8000 });
  // Coming back shows the same.
  await page.reload();
  await expect(page.getByTestId("bubble-mine").getByTestId("ticks")).toHaveAttribute(
    "aria-label",
    "Read",
    { timeout: 15_000 },
  );
});
