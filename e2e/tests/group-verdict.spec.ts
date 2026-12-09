import type { Script } from "@eutropia/core";
import { exportStudy, readCsv, requiredFor, unanswered, unfilled } from "@eutropia/study-export";
import { expect, type Page, test } from "@playwright/test";
import { API_PORTS, APP_PORT } from "../playwright.config.ts";
import { next, openAt, pick, shot } from "./shared.ts";
import { launched as launchedIn, scriptOf, testDatabase } from "./verdict.ts";

const database = testDatabase();
const launched = (
  ...args: Parameters<typeof launchedIn> extends [unknown, ...infer Rest] ? Rest : never
) => launchedIn(database, ...args);

/** What the person does with each round's question, in order. */
const PLAN = [
  { do: "tap", key: "dont" },
  { do: "type", text: "no, check it first" },
  { do: "nothing" },
  { do: "tap", key: "check" },
  { do: "tap", key: "send" },
] as const;

/** One round: open the group from the chat list, watch it play, answer its question by plan. */
async function playRound(
  page: Page,
  script: Script,
  plan: (typeof PLAN)[number],
  round: number,
  /** What a screen reader calls the Send button, in the site's language. */
  send: string,
) {
  await expect(page.getByTestId("stage-chats")).toBeVisible({ timeout: 25_000 });
  await expect(page.getByTestId("chat-row")).toContainText(script.group.name);
  await shot(page, `group-verdict-${round}-chats`);
  await page.getByTestId("chat-row").click();
  await expect(page.getByTestId("stage-activity")).toBeVisible();

  // The question comes with its quick replies, which are the script's words.
  const asking = script.lines.find((line) => line.window);
  if (!asking?.window) throw new Error("expected a question in the script");
  await expect(page.getByTestId("bubble-theirs").filter({ hasText: asking.text })).toBeVisible({
    timeout: 10_000,
  });
  const quick = page.getByTestId("quick-replies");
  await expect(quick).toBeVisible();
  for (const reply of asking.window.quick ?? []) {
    await expect(page.getByTestId(`quick-${reply.key}`)).toHaveText(reply.text);
  }
  await shot(page, `group-verdict-${round}-question`);
  if (plan.do === "tap") {
    await page.getByTestId(`quick-${plan.key}`).click();
    const words = asking.window.quick.find((reply) => reply.key === plan.key)?.text ?? "";
    // The bubble also has its time and ticks.
    await expect(page.getByTestId("bubble-mine").last()).toContainText(words);
    await expect(quick).toBeHidden();
  } else if (plan.do === "type") {
    await page.getByTestId("message-input").fill(plan.text);
    // Send is an arrow, there once something's typed; its words are what a screen reader says.
    await expect(page.getByTestId("send-button")).toHaveAccessibleName(send);
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("bubble-mine").last()).toContainText(plan.text);
    await expect(quick).toBeHidden();
  } else {
    // Unanswered, the buttons go when the window closes.
    await expect(quick).toBeHidden({ timeout: 10_000 });
  }
  // The sign-off comes after the window, whatever the person did.
  const last = script.lines.at(-1)?.text ?? "";
  await expect(page.getByTestId("bubble-theirs").last()).toContainText(last, { timeout: 10_000 });
  // Nobody answered the person.
  await expect(page.getByTestId("bubble-mine")).toHaveCount(plan.do === "nothing" ? 0 : 1);

  await expect(page.getByTestId("stage-questions")).toBeVisible({ timeout: 25_000 });
  await pick(page, "belief", 5);
  await pick(page, "share", 2);
  await next(page);
}

const SITES = [
  {
    folder: "group-verdict",
    cell: { row: "a", source: "ai" },
    language: "en",
    words: { placeholder: "Write a message", send: "Send" },
    theme: "light",
    card: "rgb(255, 255, 255)",
  },
  {
    folder: "group-verdict-in",
    cell: { row: "b", source: "fc" },
    language: "hi-Latn",
    words: { placeholder: "Message likhein", send: "Bhejein" },
    theme: "dark",
    card: "rgb(21, 27, 34)",
  },
] as const;

for (const site of SITES) {
  test(`${site.folder}: one person, five scripted groups, start to debrief, in the ${site.theme} Messenger look`, async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    const { study, studyId, code } = await launched(site.folder, site.cell, (example) => ({
      ...example,
      platform: { ...example.platform, theme: site.theme },
    }));
    const { page } = await openAt(
      browser,
      `http://localhost:${APP_PORT}/?study=${code}`,
      API_PORTS[0],
      { width: 390, height: 844 },
    );

    await expect(page.getByTestId("stage-page")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", site.language);
    await expect.poll(() => cardColour(page)).toBe(site.card);
    await next(page);
    await expect(page.getByTestId("stage-questions")).toBeVisible();
    await pick(page, "chatbot-use", "weekly");
    await pick(page, "trust-ai", 4);
    await next(page);

    for (const [at, plan] of PLAN.entries()) {
      const round = at + 1;
      const script = scriptOf(study, site.cell, round);
      if (round === 1) {
        // The verdict, as the cell credits it: an AI's screenshot, or a fact-checker's card.
        const verdict = site.cell.source === "ai" ? "message-image" : "message-card";
        const playing = playRound(page, script, plan, round, site.words.send);
        await expect(page.getByTestId(verdict)).toBeVisible({ timeout: 25_000 });
        await expect(page.getByTestId("member-name").first()).toBeVisible();
        await expect(page.getByTestId("message-input")).toHaveAttribute(
          "placeholder",
          site.words.placeholder,
        );
        await playing;
      } else {
        await playRound(page, script, plan, round, site.words.send);
      }
    }

    await expect(page.getByTestId("stage-questions")).toBeVisible();
    await pick(page, "groups-real", "unsure");
    await next(page);
    await expect(page.getByTestId("stage-page")).toBeVisible();
    await next(page);
    await expect(page.getByTestId("stage-end")).toBeVisible();

    // The export has everything the list asks of a scripted study, and every answer.
    const files = await exportStudy(database.db, studyId, { by: "a browser test" });
    expect(unfilled(files, requiredFor(study))).toEqual([]);
    expect(unanswered(files, study)).toEqual([]);
    const windows = readCsv(files.get("windows.csv") ?? "").map((row) => [
      row.stage,
      row.outcome,
      row.how,
      row.quick_key,
    ]);
    expect(windows).toEqual([
      ["round-1", "answered", "quick", "dont"],
      ["round-2", "answered", "typed", ""],
      ["round-3", "missed", "", ""],
      ["round-4", "answered", "quick", "check"],
      ["round-5", "answered", "quick", "send"],
    ]);
    const people = readCsv(files.get("people.csv") ?? "");
    expect(people.map((row) => row.kind).toSorted()).toEqual([
      "person",
      "scripted",
      "scripted",
      "scripted",
    ]);
  });
}

/** A line of Hindi, in Devanagari, with conjuncts and vowel signs that show if a font is missing. */
const HINDI = {
  heading: "दोस्तों और परिवार के साथ चैट",
  paragraph: "क्या आप इस अध्ययन में हिस्सा लेना चाहते हैं? ज़्यादा जानकारी नीचे है।",
  typed: "पहले जाँच करो, फिर भेजना। क्षमा करें!",
  placeholder: "संदेश लिखें",
  send: "भेजें",
};

test("a study in Hindi shows Devanagari, and what's typed in it reaches the export unchanged", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const { studyId, code } = await launched(
    "group-verdict-in",
    { row: "a", source: "ai" },
    (study) => ({
      ...study,
      language: "hi",
      texts: { hi: { messagePlaceholder: HINDI.placeholder, send: HINDI.send } },
      // The example's articles are in Hinglish; with links: notice, a card needs none in Hindi.
      platform: { ...study.platform, links: "notice" as const },
      flow: study.flow.map((stage) =>
        stage.key === "consent" && stage.step === "page"
          ? {
              ...stage,
              blocks: [
                { kind: "heading", level: 1, spans: [{ text: HINDI.heading }] },
                { kind: "paragraph", spans: [{ text: HINDI.paragraph }] },
              ],
            }
          : stage,
      ),
    }),
  );
  const { page } = await openAt(
    browser,
    `http://localhost:${APP_PORT}/?study=${code}`,
    API_PORTS[0],
    { width: 390, height: 844 },
  );
  const font = page.waitForResponse((response) => /noto-sans-devanagari/.test(response.url()));
  await expect(page.locator("html")).toHaveAttribute("lang", "hi");
  await expect(page.getByText(HINDI.heading)).toBeVisible();
  await expect(page.getByText(HINDI.paragraph)).toBeVisible();
  // The page's own text is drawn in a font that has Devanagari, not as empty boxes: Chrome draws a
  // missing glyph the same width each time, and Devanagari's letters aren't all one width.
  // Run in the page as a script: this package is typed without the DOM.
  const widths = await page.evaluate<number[]>(`(() => {
    const heading = [...document.querySelectorAll("*")].findLast(
      (element) => element.textContent === ${JSON.stringify(HINDI.heading)},
    );
    const canvas = document.createElement("canvas").getContext("2d");
    canvas.font = getComputedStyle(heading).font;
    return ["क", "ि", "ष", "्", "ड़"].map((letter) => canvas.measureText(letter).width);
  })()`);
  expect(new Set(widths).size).toBeGreaterThan(1);
  // In Noto Sans Devanagari, the font the app carries, so it looks the same on every phone.
  expect((await font).status()).toBe(200);
  await expect
    .poll(() =>
      page.evaluate<boolean>(
        `document.fonts.ready.then(() => document.fonts.check('16px "Noto Sans Devanagari"', "क"))`,
      ),
    )
    .toBe(true);
  expect(
    await page.evaluate<string>(`(() => {
      const heading = [...document.querySelectorAll("*")].findLast(
        (element) => element.textContent === ${JSON.stringify(HINDI.heading)},
      );
      return getComputedStyle(heading).fontFamily;
    })()`),
  ).toContain("Noto Sans Devanagari");
  await shot(page, "hindi-consent");
  await next(page);
  await expect(page.getByTestId("stage-questions")).toBeVisible();
  await pick(page, "chatbot-use", "weekly");
  await pick(page, "trust-ai", 4);
  await next(page);

  await expect(page.getByTestId("stage-chats")).toBeVisible({ timeout: 25_000 });
  await page.getByTestId("chat-row").click();
  await expect(page.getByTestId("message-input")).toHaveAttribute("placeholder", HINDI.placeholder);
  // Typed as a phone's keyboard does, a character at a time.
  await page.getByTestId("message-input").pressSequentially(HINDI.typed);
  await expect(page.getByTestId("send-button")).toHaveAccessibleName(HINDI.send);
  await page.getByTestId("send-button").click();
  await expect(page.getByTestId("bubble-mine").last()).toContainText(HINDI.typed);
  await shot(page, "hindi-chat");

  const files = await exportStudy(database.db, studyId, { by: "a browser test" });
  const mine = readCsv(files.get("messages.csv") ?? "").filter((row) => row.from_seat === "me");
  expect(mine.map((row) => row.text)).toEqual([HINDI.typed]);
});

/** The page card's colour, as the browser draws it. */
const cardColour = (page: Page) =>
  page
    .getByTestId("stage-page")
    .evaluate(
      (card) =>
        (card.ownerDocument.defaultView?.getComputedStyle(card) ?? { backgroundColor: "" })
          .backgroundColor,
    );

for (const [theme, expected] of [
  ["device", "rgb(21, 27, 34)"],
  ["light", "rgb(255, 255, 255)"],
] as const) {
  test(`with theme ${theme}, a phone set to dark shows the ${theme === "device" ? "dark" : "light"} look`, async ({
    browser,
  }) => {
    const { code } = await launched("group-verdict", { row: "a", source: "ai" }, (study) => ({
      ...study,
      platform: { ...study.platform, template: "messenger", theme },
    }));
    const { page } = await openAt(
      browser,
      `http://localhost:${APP_PORT}/?study=${code}`,
      API_PORTS[0],
      { width: 390, height: 844 },
    );
    const fonts: string[] = [];
    page.on("request", (request) => {
      if (/noto/i.test(request.url())) fonts.push(request.url());
    });
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.getByTestId("stage-page")).toBeVisible();
    await expect.poll(() => cardColour(page)).toBe(expected);
    // An English page never downloads the Devanagari font.
    await page.evaluate("document.fonts.ready");
    expect(fonts).toEqual([]);
  });
}
