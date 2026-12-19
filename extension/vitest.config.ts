import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

// The app's code is the repository this folder sits in.
const CORE = resolve(import.meta.dirname, "..");

export default defineConfig({
  resolve: { alias: { "@": resolve(CORE, "src") } },
  // Only the extension's own unit tests; the app's run from the repository root.
  test: { include: ["src/**/*.test.ts"] },
});
