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
  /** A phone's touches. Off, a computer's mouse. */
  touch = true,
  /** Whose verdict: an AI's screenshot, or a fact-checker's card. */
  source: "ai" | "fc" = "ai",
  change: (study: StudyDefinition) => StudyDefinition = inMessenger,
) {
  const { studyId, code } = await launched(database, "group-verdict", { row: "a", source }, change);
  const { page } = await openAt(
    browser,
    `http://localhost:${APP_PORT}/?study=${code}`,
    API_PORTS[0],
    viewport,
    touch,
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

/** Whether an element, the last with its id unless another is named, is wholly in the window. */
const inView = (page: Page, id: string, nth = -1) =>
  page
    .getByTestId(id)
    .nth(nth)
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

test("in a browser that shrinks the page for the keyboard, the message box and the newest line stay in view", async ({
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

test("holding a message opens the menu; a reaction shows on it, and tapping it again takes it back", async ({
  browser,
}) => {
  const { page, studyId } = await toTheList(browser);
  await page.getByTestId("chat-row").click();
  const first = page.getByTestId("bubble-theirs").first();
  await expect(first).toBeVisible({ timeout: 10_000 });
  // Holding doesn't select the words, as it wouldn't in an app.
  expect(
    await first.evaluate(
      (element) => element.ownerDocument.defaultView?.getComputedStyle(element).userSelect,
    ),
  ).toBe("none");
  await first.click({ delay: 700 });
  // A phone can't hover, so holding leaves no hover button behind, even for a moment.
  expect(await page.getByTestId("message-actions").count()).toBe(0);
  const menu = page.getByTestId("action-menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId(/^react-/)).toHaveCount(6);
  await expect(menu.getByTestId("menu-reply")).toBeVisible();
  await shot(page, "messenger-menu");
  await menu.getByTestId("react-❤️").click();
  await expect(menu).toBeHidden();
  await expect(first.getByTestId("reaction-badge")).toHaveText("❤️");
  await shot(page, "messenger-reaction");
  await first.click({ delay: 700 });
  await page.getByTestId("action-menu").getByTestId("react-❤️").click();
  await expect(first.getByTestId("reaction-badge")).toHaveCount(0);
  await expect
    .poll(async () => {
      const files = await exportStudy(database.db, studyId, { by: "a browser test" });
      return readCsv(files.get("reactions.csv") ?? "").map((row) => row.emoji);
    })
    .toEqual(["❤️", ""]);
});

test("on a computer, a button on hover opens the same menu", async ({ browser }) => {
  const { page } = await toTheList(browser, { width: 1200, height: 800 }, false);
  await page.getByTestId("chat-row").click();
  const first = page.getByTestId("bubble-theirs").first();
  await expect(first).toBeVisible({ timeout: 10_000 });
  await first.hover();
  await page.getByTestId("message-actions").click();
  await expect(page.getByTestId("action-menu")).toBeVisible();
});

test("a reply quotes the message in the box, then in the bubble, and the quote goes back to it", async ({
  browser,
}) => {
  const { page } = await toTheList(browser, { width: 390, height: 600 });
  await page.getByTestId("chat-row").click();
  await expect(page.getByTestId("quick-replies")).toBeVisible({ timeout: 15_000 });
  const first = page.getByTestId("bubble-theirs").first();
  const words = "The city library is waiving all late fees this month! Return everything now";

  // Swiping a message to the right replies to it, as the menu's Reply does.
  await first.scrollIntoViewIfNeeded();
  const box = await first.boundingBox();
  if (!box) throw new Error("expected the bubble on screen");
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 4 });
  await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByTestId("composer-quote")).toContainText(words);
  await page.getByTestId("composer-quote-close").click();
  await expect(page.getByTestId("composer-quote")).toHaveCount(0);

  await first.click({ delay: 700 });
  await page.getByTestId("menu-reply").click();
  await expect(page.getByTestId("composer-quote")).toContainText("Maya");
  await page.getByTestId("message-input").fill("is it though?");
  await page.getByTestId("send-button").click();
  const quote = page.getByTestId("bubble-mine").getByTestId("bubble-quote");
  await expect(quote).toContainText(words);
  await expect(page.getByTestId("composer-quote")).toHaveCount(0);
  // Sending goes to the newest message, even from higher up the chat.
  await expect.poll(() => inView(page, "bubble-mine")).toBe(true);
  await shot(page, "messenger-reply");
  // Tapping the quote goes back up to the message.
  await quote.click();
  await expect.poll(() => inView(page, "bubble-theirs", 0)).toBe(true);
});

test("forwarding: the sheet lists the study's chats, sends to those picked, and says Forwarded", async ({
  browser,
}) => {
  const { page, studyId } = await toTheList(browser);
  await page.getByTestId("chat-row").click();
  const first = page.getByTestId("bubble-theirs").first();
  await expect(first).toBeVisible({ timeout: 10_000 });
  await first.click({ delay: 700 });
  await page.getByTestId("menu-forward").click();
  const sheet = page.getByTestId("forward-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId(/^forward-chat-/)).toHaveCount(2);
  // The search box narrows the list.
  await sheet.getByTestId("forward-search").fill("off");
  await expect(sheet.getByTestId(/^forward-chat-/)).toHaveCount(1);
  await sheet.getByTestId("forward-search").fill("");
  await sheet.getByTestId("forward-chat-family").click();
  await sheet.getByTestId("forward-chat-office").click();
  await shot(page, "messenger-forward");
  // A double tap on Send is one forward.
  await sheet.getByTestId("forward-send").dblclick();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId("forwarded-notice")).toBeVisible();

  // The arrow beside a picture opens the same sheet; closing it sends nothing.
  await page.getByTestId("forward-arrow").first().click();
  await expect(page.getByTestId("forward-sheet")).toBeVisible();
  await page.getByTestId("forward-close").click();
  await expect(page.getByTestId("forward-sheet")).toBeHidden();
  await expect
    .poll(async () => {
      const files = await exportStudy(database.db, studyId, { by: "a browser test" });
      return readCsv(files.get("forwards.csv") ?? "").map((row) => row.chats);
    })
    .toEqual(["family;office"]);
  await expect.poll(async () => (await eventsOf(studyId, "forward.cancelled")).length).toBe(1);
});

test("a fact-check card opens its article over the chat, and back closes it", async ({
  browser,
}) => {
  const { page, studyId } = await toTheList(browser, undefined, true, "fc");
  await page.getByTestId("chat-row").click();
  await page.getByTestId("message-card").click({ timeout: 15_000 });
  const article = page.getByTestId("article-page");
  await expect(article).toBeVisible();
  await expect(article).toContainText("City library waives all late fees this month");
  await expect(article).toContainText("Check Desk");
  // It slides in over the chat; the picture is of where it stops.
  await expect.poll(async () => (await article.boundingBox())?.y).toBe(0);
  await shot(page, "messenger-article");
  await page.getByTestId("article-back").click();
  await expect(article).toBeHidden();
  await expect(page.getByTestId("stage-activity")).toBeVisible();
  await expect
    .poll(async () => {
      const files = await exportStudy(database.db, studyId, { by: "a browser test" });
      return readCsv(files.get("articles.csv") ?? "").map((row) => [
        row.card,
        row.closed_at !== "",
      ]);
    })
    .toEqual([["fc-r1", true]]);
});

test("with links: notice, a card says links don't open in this study", async ({ browser }) => {
  const notice = (study: StudyDefinition) => {
    const changed = inMessenger(study);
    return { ...changed, platform: { ...changed.platform, links: "notice" as const } };
  };
  const { page } = await toTheList(browser, undefined, true, "fc", notice);
  await page.getByTestId("chat-row").click();
  await page.getByTestId("message-card").click({ timeout: 15_000 });
  await expect(page.getByTestId("links-notice")).toHaveText("Links don't open in this study");
  await expect(page.getByTestId("article-page")).toHaveCount(0);
});

/** Where an element's bottom edge is on the screen. */
const bottomOf = async (element: ReturnType<Page["getByTestId"]>) => {
  const box = await element.boundingBox();
  return box ? box.y + box.height : Number.NaN;
};

/**
 * Long names, in Hinglish, as the India site's might be: each near the study check's limit of 60
 * characters, and a last line longer than any row has room for.
 */
const LONG = {
  group: "Sharma Parivar aur Rishtedaar (Dilli, Lucknow, Jaipur)",
  members: ["Priyanka Raghavendran", "Arjun Venkataraman", "Neha Chaturvedi-Bhattacharya"],
  chat: "Mohalla Residents Welfare Association (Block C, Phase 2) 🏠",
  last: "Kal subah 10 baje se dopahar 2 baje tak paani ki supply band rahegi, sab log dhyan dein",
};

test("at 360 pixels, the longest names stay on the screen: the list, the header and the forward sheet", async ({
  browser,
}) => {
  const long = (study: StudyDefinition): StudyDefinition => {
    const changed = inMessenger(study);
    return {
      ...changed,
      chats: [
        { key: "family", name: LONG.chat, last: LONG.last, time: "Yesterday" },
        {
          key: "office",
          name: "Office ke Saathi aur Purane Colleagues (Gurgaon)",
          last: LONG.last,
          time: "Monday",
        },
      ],
      scripts: Object.fromEntries(
        Object.entries(changed.scripts ?? {}).map(([name, script]) => [
          name,
          {
            ...script,
            group: { ...script.group, name: LONG.group },
            preview: LONG.last,
            cast: Object.fromEntries(
              Object.entries(script.cast).map(([seat, member], at) => [
                seat,
                { ...member, name: LONG.members[at] ?? member.name },
              ]),
            ),
          },
        ]),
      ),
    };
  };
  const { page } = await toTheList(browser, { width: 360, height: 740 }, true, "ai", long);
  /** Whether nothing on the page reaches past the right edge, and the page doesn't scroll sideways. */
  // Run in the page as a script: this package is typed without the DOM.
  const fits = () =>
    page.evaluate<{ scrolls: boolean; over: string[] }>(`(() => {
      const width = document.documentElement.clientWidth;
      const over = [...document.querySelectorAll("[data-testid]")].filter((element) => {
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.right > width + 0.5;
      });
      return {
        scrolls: document.documentElement.scrollWidth > width,
        over: over.map((element) => element.getAttribute("data-testid")),
      };
    })()`);
  await expect(page.getByTestId("chat-row")).toContainText("Sharma Parivar");
  expect(await fits()).toEqual({ scrolls: false, over: [] });
  await shot(page, "messenger-360-list");

  await page.getByTestId("chat-row").click();
  await expect(page.getByTestId("group-name")).toBeVisible();
  const first = page.getByTestId("bubble-theirs").first();
  await expect(first).toBeVisible({ timeout: 10_000 });
  expect(await fits()).toEqual({ scrolls: false, over: [] });
  await shot(page, "messenger-360-chat");

  await first.click({ delay: 700 });
  await page.getByTestId("menu-forward").click();
  // It slides up from the bottom; measured where it stops.
  const sheet = page.getByTestId("forward-sheet");
  await expect.poll(async () => Math.round(await bottomOf(sheet))).toBe(740);
  expect(await fits()).toEqual({ scrolls: false, over: [] });
  await shot(page, "messenger-360-forward");
});

test("an article still open when the round ends is closed then, with how far it was read", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  // The round, and its script, shrunk to a fifth, so its timer ends it soon.
  const short = (study: StudyDefinition): StudyDefinition => {
    const changed = inMessenger(study);
    return {
      ...changed,
      flow: changed.flow.map((stage) =>
        stage.step === "activity" ? { ...stage, seconds: 14 } : stage,
      ),
      scripts: Object.fromEntries(
        Object.entries(changed.scripts ?? {}).map(([name, script]) => [
          name,
          {
            ...script,
            lines: script.lines.map((line) => ({
              ...line,
              at: Math.round(line.at * 2) / 10,
              ...(line.window && {
                window: { ...line.window, seconds: Math.ceil(line.window.seconds / 5) },
              }),
            })),
          },
        ]),
      ),
    };
  };
  const { page, studyId } = await toTheList(browser, undefined, true, "fc", short);
  await page.getByTestId("chat-row").click();
  await page.getByTestId("message-card").click({ timeout: 15_000 });
  await expect(page.getByTestId("article-page")).toBeVisible();
  // Nobody presses back: the round's timer ends it, and the page goes with it.
  await expect(page.getByTestId("stage-questions")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("article-page")).toHaveCount(0);
  await expect
    .poll(async () => {
      const files = await exportStudy(database.db, studyId, { by: "a browser test" });
      return readCsv(files.get("articles.csv") ?? "").map((row) => [
        row.closed_at !== "",
        row.furthest !== "",
      ]);
    })
    .toEqual([[true, true]]);
});

/**
 * A stand-in for a phone browser's visual viewport, put in before the app loads. Chrome on
 * Android and Safari on an iPhone leave the page its full height when the keyboard opens: only
 * this shrinks, and they pan it to the box being typed in. `__keyboard(height, pan)` does that.
 */
const PHONE_VIEWPORT = `(() => {
  const fake = new EventTarget();
  let height = window.innerHeight;
  let top = 0;
  Object.defineProperties(fake, {
    height: { get: () => height },
    width: { get: () => window.innerWidth },
    offsetTop: { get: () => top },
    offsetLeft: { get: () => 0 },
    pageTop: { get: () => top },
    pageLeft: { get: () => 0 },
    scale: { get: () => 1 },
  });
  Object.defineProperty(window, "visualViewport", { get: () => fake, configurable: true });
  window.__keyboard = (keyboard, pan) => {
    height = window.innerHeight - keyboard;
    top = pan;
    fake.dispatchEvent(new Event("resize"));
    fake.dispatchEvent(new Event("scroll"));
  };
})()`;

test("with a phone's keyboard up, the chat fits what's still showing: header at its top, the box and newest line in it", async ({
  browser,
}) => {
  const { page } = await toTheList(browser);
  await page.addInitScript(PHONE_VIEWPORT);
  await page.reload();
  await page.getByTestId("chat-row").click({ timeout: 15_000 });
  await expect(page.getByTestId("quick-replies")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("message-input").focus();
  // A keyboard of 400 pixels, and the page panned 300 down to the box, as Chrome on Android does.
  await page.evaluate("window.__keyboard(400, 300)");
  /** Where an element is, against the part of the page still showing. */
  const placed = (id: string) =>
    page
      .getByTestId(id)
      .last()
      .evaluate((element) => {
        const box = element.getBoundingClientRect();
        const view = element.ownerDocument.defaultView?.visualViewport;
        const top = view?.offsetTop ?? 0;
        const bottom = top + (view?.height ?? 0);
        return { top: Math.round(box.top - top), inside: box.top >= top && box.bottom <= bottom };
      });
  await expect.poll(async () => (await placed("message-input")).inside).toBe(true);
  await expect.poll(async () => (await placed("bubble-theirs")).inside).toBe(true);
  // The header stays at the top of what shows: the page hasn't jumped it out of sight.
  const header = await placed("group-name");
  expect(header.inside).toBe(true);
  expect(header.top).toBeLessThan(60);
});
