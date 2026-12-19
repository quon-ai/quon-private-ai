/**
 * Builds the extension into dist/.
 *
 * Three builds, because MV3 needs three kinds of script:
 *  - extension pages (frame, options, popup) and the service worker as ES modules;
 *  - the content script as one classic script (content scripts cannot be modules);
 *  - the page-world guard, also a classic script.
 *
 * QUON_EXT_TEST=1 builds a test variant whose content scripts and network rules
 * also cover the local fixture site and whose host permissions include the
 * local test backend, so Playwright needs no permission prompt.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { build } from "vite";

import { ports } from "./ports.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CORE = resolve(ROOT, ".."); // the app's code: the repository this folder sits in
const TEST = process.env.QUON_EXT_TEST === "1";
// Test builds go to their own folder, so a test run never replaces the build
// loaded in the browser.
const OUT = resolve(ROOT, TEST ? "dist-test" : "dist");
const FIXTURE_ORIGIN = process.env.QUON_EXT_FIXTURE_ORIGIN ?? `http://localhost:${ports.site}`;
const BACKEND_ORIGIN = process.env.QUON_EXT_BACKEND_ORIGIN ?? `http://localhost:${ports.backend}`;
// QUON_EXT_SEED=<file> pre-connects the build to a local probe server, so trying
// it on the real site needs no copy-paste of the key. Local servers only.
const SEED = process.env.QUON_EXT_SEED
  ? JSON.parse(readFileSync(process.env.QUON_EXT_SEED, "utf8"))
  : null;
if (SEED) {
  const host = new URL(SEED.apiBase).hostname;
  if (host !== "localhost" && host !== "127.0.0.1")
    throw new Error(`seed must point at a local server, not ${host}`);
  if (typeof SEED.token !== "string" || !SEED.token) throw new Error("seed has no token");
}

const shared = {
  configFile: false,
  logLevel: "warn",
  resolve: { alias: { "@": resolve(CORE, "src") } },
  define: {
    __QUON_TEST__: JSON.stringify(TEST),
    __QUON_SEED__: JSON.stringify(SEED),
    // Probe builds log why a send failed to the page console; the seed itself
    // stays in the worker.
    __QUON_PROBE__: JSON.stringify(Boolean(SEED)),
    // The content scripts are registered by the worker (src/background/sites.ts).
    __QUON_FIXTURE__: JSON.stringify(TEST ? FIXTURE_ORIGIN : null),
  },
};

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

await build({
  ...shared,
  root: resolve(ROOT, "src"),
  base: "./",
  plugins: [react()],
  build: {
    outDir: OUT,
    emptyOutDir: false,
    target: "chrome116",
    modulePreload: false,
    rollupOptions: {
      input: {
        frame: resolve(ROOT, "src/frame/frame.html"),
        options: resolve(ROOT, "src/options/options.html"),
        popup: resolve(ROOT, "src/popup/popup.html"),
        background: resolve(ROOT, "src/background/index.ts"),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === "background" ? "background.js" : "assets/[name]-[hash].js",
      },
    },
  },
});

for (const [name, entry] of [
  ["content", "src/content/index.ts"],
  ["page-guard", "src/page-guard.ts"],
]) {
  await build({
    ...shared,
    build: {
      outDir: OUT,
      emptyOutDir: false,
      target: "chrome116",
      lib: {
        entry: resolve(ROOT, entry),
        formats: ["iife"],
        name: name.replace("-", "_"),
        fileName: () => `${name}.js`,
      },
    },
  });
}

// Pages are emitted under their source folder; move them to the root.
for (const page of ["frame", "options", "popup"]) {
  const html = readFileSync(resolve(OUT, page, `${page}.html`), "utf8").replaceAll(
    '"../assets/',
    '"./assets/',
  );
  writeFileSync(resolve(OUT, `${page}.html`), html);
  rmSync(resolve(OUT, page), { recursive: true, force: true });
}

const manifest = JSON.parse(readFileSync(resolve(ROOT, "src/manifest.json"), "utf8"));
const rules = JSON.parse(readFileSync(resolve(ROOT, "rules/default-deny.json"), "utf8"));
if (TEST) {
  const fixture = `${FIXTURE_ORIGIN}/*`;
  manifest.name += " (test)";
  manifest.host_permissions.push(fixture, `${BACKEND_ORIGIN}/*`);
  manifest.web_accessible_resources[0].matches.push(fixture);
  manifest.content_security_policy.extension_pages =
    manifest.content_security_policy.extension_pages.replace(
      "frame-ancestors",
      `frame-ancestors ${FIXTURE_ORIGIN}`,
    );
  const port = new URL(FIXTURE_ORIGIN).port;
  const extra = rules.map((r) => ({
    ...r,
    id: r.id + 100,
    condition: {
      ...r.condition,
      requestDomains: undefined,
      urlFilter: `|http://localhost:${port}/`,
    },
  }));
  rules.push(...extra);
}
if (SEED) {
  manifest.name += " (probe)";
  manifest.host_permissions.push(`${new URL(SEED.apiBase).origin}/*`);
}
mkdirSync(resolve(OUT, "rules"), { recursive: true });
writeFileSync(resolve(OUT, "rules/default-deny.json"), JSON.stringify(rules, null, 2));
writeFileSync(resolve(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));
cpSync(resolve(ROOT, "src/icons"), resolve(OUT, "icons"), { recursive: true });
console.log(`built ${TEST ? "test " : ""}${SEED ? "probe " : ""}extension into ${OUT}`);
