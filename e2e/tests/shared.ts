import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, expect, type Page } from "@playwright/test";

/** Set SHOTS to a folder to keep a picture of each screen, for looking at by eye. */
export async function shot(page: Page, name: string): Promise<void> {
  const shots = process.env.SHOTS;
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
}

/**
 * Opens the app at an address, in its own browser profile, pointed at one copy of the server.
 * Each profile has its own storage, as two people's browsers do.
 */
export async function openAt(
  browser: Browser,
  address: string,
  apiPort: number,
  viewport = { width: 1280, height: 800 },
  /** For a phone: touches, not a mouse. */
  touch = false,
) {
  const context = await browser.newContext({
    viewport,
    ...(touch && { hasTouch: true, isMobile: true }),
  });
  await context.addInitScript((url) => {
    (globalThis as { EUTROPIA_SERVER_URL?: string }).EUTROPIA_SERVER_URL = url;
  }, `http://localhost:${apiPort}`);
  const page = await context.newPage();
  // Everything the server sent this browser, to check what a seat could have seen.
  const received: string[] = [];
  page.on("websocket", (socket) => {
    socket.on("framereceived", (frame) => received.push(String(frame.payload)));
  });
  await page.goto(address);
  return { page, received, context };
}

export async function pick(page: Page, question: string, value: string | number): Promise<void> {
  await page.getByTestId(`option-${question}-${value}`).click();
}

export const next = (page: Page) => page.getByTestId("continue-button").click();

/** From the welcome page to the chat's doorstep. */
export async function toChat(page: Page): Promise<void> {
  await next(page);
  await expect(page.getByTestId("stage-questions")).toBeVisible();
  await pick(page, "often", 3);
  await pick(page, "weather", "in");
  await next(page);
}
