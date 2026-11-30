import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { defineConfig } from "vitest/config";

// Real model calls, which cost money. Run by hand with `pnpm test:live`, never in CI.
if (existsSync(".env")) loadEnvFile(".env");

export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.live.ts"],
    testTimeout: 60_000,
  },
});
