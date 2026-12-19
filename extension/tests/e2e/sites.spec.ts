/**
 * The toolbar panel's switch per site. Off means QUON stays out of that site
 * entirely: no box, no guards, the site sends what it is given. The other
 * site is not touched, and switching back on brings everything back.
 */
import type { BrowserContext, Page, Worker } from "@playwright/test";

import { connect, expect, openSite, recorded, reset, SITE, test } from "./harness";

test.beforeEach(() => reset());

const NAME = "Bernd Beispielmann";

async function tabIdOf(worker: Worker, url: string): Promise<number> {
  return worker.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id!, url);
}

async function openPanel(
  context: BrowserContext,
  extensionId: string,
  tabId: number,
  minutes?: number,
): Promise<Page> {
  const panel = await context.newPage();
  const end = minutes === undefined ? "" : `&minutes=${minutes}`;
  await panel.goto(`chrome-extension://${extensionId}/popup.html?tab=${tabId}${end}`);
  await panel.getByRole("switch").first().waitFor();
  return panel;
}

const badge = (worker: Worker, tabId: number) =>
  worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);

test("switching QUON off leaves a site alone, and switching it on brings the box back", async ({
  context,
  extensionId,
  worker,
}) => {
  await connect(context, extensionId);
  const { page } = await openSite(context);
  const tabId = await tabIdOf(worker, `${SITE}/new`);
  const panel = await openPanel(context, extensionId, tabId);
  const claudeSwitch = panel.getByRole("switch", { name: /claude\.ai/ });
  await expect(claudeSwitch).toHaveAttribute("aria-checked", "true");
  await expect(panel.locator(".hint").first()).toContainText(/schwärzt QUON|redacted by QUON/);

  // The switch asks first, and nothing changes on "Abbrechen".
  await claudeSwitch.click();
  await expect(panel.getByRole("alertdialog")).toContainText(/ungeschwärzt|unredacted/);
  await panel.screenshot({
    path: "test-results/panel-ask.png",
    clip: { x: 0, y: 0, width: 300, height: 400 },
  });
  await panel.getByRole("button", { name: /Abbrechen|Cancel/ }).click();
  await expect(claudeSwitch).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("quon-frame-host")).toHaveCount(1);

  // Off: the tab reloads without QUON in it.
  const reloaded = page.waitForEvent("load");
  await claudeSwitch.click();
  await panel.getByRole("button", { name: /Bis ich QUON|Until I switch/ }).click();
  await reloaded;
  await expect(claudeSwitch).toHaveAttribute("aria-checked", "false");
  await expect(panel.locator(".hint.warn")).toContainText(/ungeschwärzt|unredacted/);
  await panel.waitForTimeout(300); // the switch's slide
  await panel.screenshot({
    path: "test-results/panel-off.png",
    clip: { x: 0, y: 0, width: 300, height: 240 },
  });
  await page.waitForTimeout(800);
  await expect(page.locator("quon-frame-host")).toHaveCount(0);
  expect(await badge(worker, tabId)).toMatch(/^(AUS|OFF)$/);

  // The site works as if QUON were not installed, unredacted, as the panel says.
  const input = page.locator('[data-testid="chat-input"]');
  await input.click();
  await page.keyboard.type(`Ich bin ${NAME}.`);
  await expect(input).toHaveText(`Ich bin ${NAME}.`);
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => (await recorded()).recorded.filter((r) => r.path === "/api/send").length)
    .toBe(1);
  expect((await recorded()).recorded.find((r) => r.path === "/api/send")!.body).toContain(NAME);

  // The other site keeps QUON.
  const gpt = await openSite(context, "/gpt");
  await expect(gpt.frame.locator("textarea")).toBeVisible();
  await gpt.page.close();

  // Saving the options page must not switch the site back on behind the panel's back.
  await connect(context, extensionId);
  const again = await openPanel(context, extensionId, tabId);
  await expect(again.getByRole("switch", { name: /claude\.ai/ })).toHaveAttribute(
    "aria-checked",
    "false",
  );

  // On again: the box is back and the site's own composer is guarded again.
  const back = page.waitForEvent("load");
  await again.getByRole("switch", { name: /claude\.ai/ }).click();
  await back;
  await expect(page.locator("quon-frame-host")).toHaveCount(1, { timeout: 10_000 });
  expect(await badge(worker, tabId)).toBe("");
  await page.evaluate(() =>
    (document.querySelector('[data-testid="chat-input"]') as HTMLElement).focus(),
  );
  await page.keyboard.type("B");
  await expect(input).toHaveText("");
});

test("a site switched off for a while comes back on by itself", async ({
  context,
  extensionId,
  worker,
}) => {
  await connect(context, extensionId);
  const { page } = await openSite(context);
  const tabId = await tabIdOf(worker, `${SITE}/new`);
  // Three seconds stand in for the half hour the panel offers.
  const panel = await openPanel(context, extensionId, tabId, 0.05);
  const reloaded = page.waitForEvent("load");
  await panel.getByRole("switch", { name: /claude\.ai/ }).click();
  await panel.getByRole("button", { name: /Für 30 Minuten|For 30 minutes/ }).click();
  await reloaded;
  await expect(panel.locator(".sites .state").first()).toContainText(/Aus bis|Off until/);
  await expect(page.locator("quon-frame-host")).toHaveCount(0);
  expect(await badge(worker, tabId)).toMatch(/^(AUS|OFF)$/);

  // While it is off the site gets what is typed, as the panel said.
  const input = page.locator('[data-testid="chat-input"]');
  await input.click();
  await page.keyboard.type(`Ich bin ${NAME}.`);
  await expect(input).toHaveText(`Ich bin ${NAME}.`);

  // The end time reloads the tab with QUON in it; the editor is guarded again.
  await expect(page.locator("quon-frame-host")).toHaveCount(1, { timeout: 20_000 });
  await expect.poll(() => badge(worker, tabId)).toBe("");
  await page.evaluate(() =>
    (document.querySelector('[data-testid="chat-input"]') as HTMLElement).focus(),
  );
  await page.keyboard.type("B");
  await expect(input).toHaveText("");
  const after = await openPanel(context, extensionId, tabId);
  await expect(after.getByRole("switch", { name: /claude\.ai/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});
