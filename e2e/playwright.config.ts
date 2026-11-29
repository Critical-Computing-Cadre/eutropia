import { defineConfig, devices } from "@playwright/test";

/** Separate ports, so this can run while the app and API are running for development. */
export const APP_PORT = 8190;
export const API_PORTS = [3210, 3211] as const;
/** A third copy that one test stops and starts again. */
export const RESTART_PORT = 3212;
/** A stand-in for a survey site: it shows the ids it was given and sends the browser back. */
export const SURVEY_PORT = 8191;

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
