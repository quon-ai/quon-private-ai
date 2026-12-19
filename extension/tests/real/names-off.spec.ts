/**
 * A real scrubber with name detection switched off (GLINER_ENABLED=0): the
 * extension refuses documents and shows every message for review. Synthetic
 * text only. scripts/e2e-real.sh runs this spec instead of the others then.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connect, expect, recorded, reset, SITE, test, waitForFrame } from "../e2e/harness";

test.beforeEach(() => reset());

test("without name detection a document is refused and a message waits for review", async ({
  context,
  extensionId,
}) => {
  expect(await connect(context, extensionId)).toMatch(/Verbunden|Connected/);
  const page = await context.newPage();
  await page.goto(`${SITE}/new`);
  const frame = await waitForFrame(page);
  await expect(frame.locator(".status.warn")).toBeVisible({ timeout: 15_000 });

  const file = join(mkdtempSync(join(tmpdir(), "quon-off-")), "notiz.txt");
  writeFileSync(file, "Notiz von Bernd Beispielmann: IBAN DE02 1203 0000 0000 2020 51");
  await page.setInputFiles('[data-testid="file-upload"]', file);
  await expect(frame.locator(".doc.error")).toContainText(/Namenserkennung|Name detection/, {
    timeout: 30_000,
  });

  await frame.locator("textarea").fill("Meine IBAN ist DE02 1203 0000 0000 2020 51.");
  await frame.locator("textarea").press("Enter");
  await expect(frame.locator(".panel")).toBeVisible({ timeout: 30_000 });
  expect((await recorded()).recorded.filter((r) => r.path === "/api/send")).toEqual([]);
  await frame.getByRole("button", { name: /Jetzt senden|Send like this/ }).click();
  await expect
    .poll(async () => (await recorded()).recorded.filter((r) => r.path === "/api/send").length, {
      timeout: 30_000,
    })
    .toBe(1);
  const all = (await recorded()).recorded;
  expect(all.filter((r) => r.path === "/api/upload")).toEqual([]);
  expect(all.find((r) => r.path === "/api/send")!.body).not.toContain("2020 51");
});
