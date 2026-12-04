import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { defineConfig } from "vitest/config";

if (existsSync(".env")) {
  loadEnvFile(".env");
}
// No test talks to the real Prolific, whatever .env holds: a server a test starts without its
// own client pays nothing. The payer's tests give a stand-in.
delete process.env.PROLIFIC_TOKEN;
delete process.env.PROLIFIC_API_URL;

/** Tests named *.itest.ts need real services, so they run separately from the fast unit tests. */
export default defineConfig({
  test: {
    include: [
      "apps/*/src/**/*.itest.ts",
      "packages/*/src/**/*.itest.ts",
      "tools/*/src/**/*.itest.ts",
    ],
    // Real services can be slow the first time they're used, especially on CI's small machines.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
