import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { configDefaults, defineConfig } from "vitest/config";

if (existsSync(".env")) {
  loadEnvFile(".env");
}
// No test talks to the real Prolific, whatever .env holds: a server a test starts without its
// own client pays nothing. The payer's tests give a stand-in.
delete process.env.PROLIFIC_TOKEN;
delete process.env.PROLIFIC_API_URL;

const ALL = [
  "apps/*/src/**/*.itest.ts",
  "packages/*/src/**/*.itest.ts",
  "tools/*/src/**/*.itest.ts",
];
/**
 * A simulation runs many people at once, and the load makes other tests' timings slip. So these
 * run on their own, after everything else has finished.
 */
const SIMULATIONS = ["apps/api/src/simulate/*.itest.ts", "apps/cli/src/simulate.itest.ts"];

/** Tests named *.itest.ts need real services, so they run separately from the fast unit tests. */
export default defineConfig({
  test: {
    // Real services can be slow the first time they're used, especially on CI's small machines.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    projects: [
      {
        extends: true,
        test: {
          name: "integration",
          include: ALL,
          exclude: [...configDefaults.exclude, ...SIMULATIONS],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: { name: "simulations", include: SIMULATIONS, sequence: { groupOrder: 1 } },
      },
    ],
  },
});
