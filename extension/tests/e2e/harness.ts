import {
  chromium,
  test as base,
  type BrowserContext,
  type Frame,
  type Page,
  type Worker,
} from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { ports } from "../../scripts/ports.mjs";

export const SITE = `http://localhost:${ports.site}`;
// The mock backend by default; scripts/e2e-real.sh points these at a real one.
export const BACKEND = process.env.QUON_EXT_BACKEND ?? `http://localhost:${ports.backend}`;
export const TOKEN = process.env.QUON_EXT_TOKEN ?? `${"a".repeat(32)}.${"B".repeat(43)}`;
const DIST = resolve(import.meta.dirname, "../../dist-test");

export interface Recorded {
  method: string;
  path: string;
  body: string;
}

export async function recorded(): Promise<{ recorded: Recorded[]; scrubCalls: number }> {
  return (await fetch(`${SITE}/__recorded`)).json();
}
export const reset = () => fetch(`${SITE}/__reset`);
export const backendDown = (down: boolean) => fetch(`${SITE}/__backend?down=${down ? 1 : 0}`);
/** Name detection on the mock server: on, switched off, or still loading. */
export const backendNames = (state: "on" | "off" | "loading") =>
  fetch(`${SITE}/__backend?names=${state}`);
/** Every scrub answers in fallback mode, as when name detection failed for a text. */
export const backendFallback = (on: boolean) => fetch(`${SITE}/__backend?fallback=${on ? 1 : 0}`);
/** The name model fails on every scrub while /health still reports it loaded. */
export const backendGlinerFails = (on: boolean) =>
  fetch(`${SITE}/__backend?glinerFails=${on ? 1 : 0}`);

type Fixtures = { context: BrowserContext; worker: Worker; extensionId: string };

export const test = base.extend<Fixtures>({
  // eslint-disable-next-line no-empty-pattern
  context: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), "quon-ext-"));
    const context = await chromium.launchPersistentContext(dir, {
      channel: "chromium",
      headless: true,
      // German first, like the product. QUON_EXT_LOCALE=en-US checks the English copy.
      locale: process.env.QUON_EXT_LOCALE ?? "de-DE",
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
    });
    await use(context);
    await context.close();
  },
  worker: async ({ context }, use) => {
    let [w] = context.serviceWorkers();
    w ??= await context.waitForEvent("serviceworker");
    await use(w);
  },
  extensionId: async ({ worker }, use) => {
    await use(new URL(worker.url()).host);
  },
});

/** Connect the extension to the mock backend through its options page. */
export async function connect(context: BrowserContext, extensionId: string, token = TOKEN) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.locator('input[type="url"]').fill(BACKEND);
  await page.locator('input[type="password"]').fill(token);
  await page.locator('button[type="submit"]').click();
  await page
    .locator(".status")
    .filter({ hasText: /Verbunden|Connected|nicht angenommen|not accepted/ })
    .waitFor();
  const text = await page.locator(".status").innerText();
  await page.close();
  return text;
}

/** Open the fixture site and wait for the QUON frame to be live. */
export async function openSite(
  context: BrowserContext,
  path = "/new",
): Promise<{ page: Page; frame: Frame }> {
  const page = await context.newPage();
  await page.goto(`${SITE}${path}`);
  const frame = await waitForFrame(page);
  await frame.locator(".status.ok").waitFor({ timeout: 10_000 });
  return { page, frame };
}

export async function waitForFrame(page: Page): Promise<Frame> {
  for (let i = 0; i < 100; i++) {
    const f = page.frames().find((fr) => fr.url().endsWith("/frame.html"));
    if (f) {
      await f.locator("textarea").waitFor();
      return f;
    }
    await page.waitForTimeout(100);
  }
  throw new Error("QUON frame did not appear");
}

export { expect } from "@playwright/test";

/** Select `text` inside the frame, as a user dragging over it would. */
export async function selectInFrame(frame: Frame, root: string, text: string): Promise<void> {
  const ok = await frame.locator(root).evaluate((el, needle) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = (n.nodeValue ?? "").indexOf(needle);
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(n, i);
      range.setEnd(n, i + needle.length);
      const sel = document.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      return true;
    }
    return false;
  }, text);
  if (!ok) throw new Error(`"${text}" not found in ${root}`);
}
