import { defineConfig } from "@playwright/test";

import { ports } from "./scripts/ports.mjs";

export default defineConfig({
  testDir: "tests",
  testMatch: "**/*.spec.ts",
  timeout: 60_000,
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  use: { trace: "retain-on-failure" },
  webServer: {
    command: "node tests/fixtures/server.mjs",
    url: `http://localhost:${ports.site}/__recorded`,
    reuseExistingServer: false,
    stdout: "ignore",
  },
});
