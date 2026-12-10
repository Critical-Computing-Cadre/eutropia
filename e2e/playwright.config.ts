import { defineConfig, devices } from "@playwright/test";

/** Separate ports, so this can run while the app and API are running for development. */
export const APP_PORT = 8190;
export const API_PORTS = [3210, 3211] as const;
/** A third copy that one test stops and starts again. */
export const RESTART_PORT = 3212;
/** A stand-in for a survey site: it shows the ids it was given and sends the browser back. */
export const SURVEY_PORT = 8191;
/** A stand-in for Prolific: it sends people to a study with an id, and takes their code back. */
export const PROLIFIC_PORT = 8192;
/**
 * A stand-in for Prolific's API, which the servers pay bonuses through, with the one token it
 * takes. Never the real Prolific: a browser test must pay nobody.
 */
export const PROLIFIC_API_PORT = 8194;
/** A stand-in for a panel that sends people by link (ADR 40), and takes them back by its links. */
export const PANEL_PORT = 8195;
export const STAND_IN_PROLIFIC_TOKEN = "e2e-stand-in-token";
/** The admin app, with /admin/ passed to the API, as CloudFront does on staging. */
export const ADMIN_PORT = 8193;
/** What the stand-in models say: three suggestions, and one reply for an AI partner. */
export const STAND_IN_SUGGESTIONS = ["Sounds good to me", "Where after that?", "Maybe the museum"];
export const STAND_IN_REPLY = "How about the aquarium first?";
/** The one correction the stand-in spell-check makes. Anything else it gives back as typed. */
export const STAND_IN_SPELLING = { typo: "passt", fixed: "past" };

export default defineConfig({
  testDir: "./tests",
  globalSetup: "./global-setup.ts",
  timeout: 60_000,
  // The tests share two server copies and one database, and one of them restarts a server.
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${APP_PORT}`,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"],
  },
});
