/**
 * Detection that is not complete: a document must not be attached at all, and
 * a typed message must be shown for review first. Assertions read what the
 * fixture provider received.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  backendFallback,
  backendGlinerFails,
  backendNames,
  connect,
  expect,
  recorded,
  reset,
  SITE,
  test,
  waitForFrame,
} from "./harness";

const NAME = "Bernd Beispielmann";
const NOTE = `Notiz von ${NAME}: IBAN DE02 1203 0000 0000 2020 51`;

function noteFile(): string {
  const file = join(mkdtempSync(join(tmpdir(), "quon-deg-")), "notiz.txt");
  writeFileSync(file, NOTE);
  return file;
}

const uploads = async () => (await recorded()).recorded.filter((r) => r.path === "/api/upload");
const sends = async () => (await recorded()).recorded.filter((r) => r.path === "/api/send");

test.beforeEach(() => reset());

test("a document scrubbed in fallback mode is not attached, alone or with a message", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const page = await context.newPage();
  await page.goto(`${SITE}/new`);
  const frame = await waitForFrame(page);
  await backendFallback(true);

  await page.setInputFiles('[data-testid="file-upload"]', noteFile());
  await expect(frame.locator(".doc.error")).toContainText(/Namenserkennung|Name detection/, {
    timeout: 15_000,
  });
  await expect(frame.locator(".doc.ready")).toHaveCount(0);
  // Alone: there is nothing to send.
  await expect(frame.getByRole("button", { name: /^(Senden|Send)$/ })).toBeDisabled();

  // With a message: the message is shown for review, and sending it takes no document along.
  await frame.locator("textarea").fill("Bitte fass die Notiz zusammen.");
  await frame.locator("textarea").press("Enter");
  await frame.getByRole("button", { name: /Jetzt senden|Send like this/ }).click();
  await expect.poll(async () => (await sends()).length).toBe(1);
  expect(await uploads()).toEqual([]);
  expect(JSON.parse((await sends())[0].body).attachments).toEqual([]);
});

test("the document can be tried again once detection is back", async ({ context, extensionId }) => {
  await connect(context, extensionId);
  const page = await context.newPage();
  await page.goto(`${SITE}/new`);
  const frame = await waitForFrame(page);
  await backendFallback(true);
  await page.setInputFiles('[data-testid="file-upload"]', noteFile());
  await expect(frame.locator(".doc.error")).toBeVisible({ timeout: 15_000 });

  await backendFallback(false);
  await frame
    .locator(".doc.error")
    .getByRole("button", { name: /Noch einmal|Try again/ })
    .click();
  await expect(frame.locator(".doc.ready")).toBeVisible({ timeout: 15_000 });
  await frame.getByRole("button", { name: /^(Senden|Send)$/ }).click();
  await expect.poll(async () => (await uploads()).length).toBe(1);
  expect((await uploads())[0].body).not.toContain("Beispielmann");
});

test("with name detection off a document is refused and a message waits for review", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  await backendNames("off");
  const page = await context.newPage();
  await page.goto(`${SITE}/new`);
  const frame = await waitForFrame(page);
  await expect(frame.locator(".status.warn")).toBeVisible({ timeout: 10_000 });

  await page.setInputFiles('[data-testid="file-upload"]', noteFile());
  await expect(frame.locator(".doc.error")).toContainText(/Namenserkennung|Name detection/, {
    timeout: 15_000,
  });

  await frame.locator("textarea").fill(`Ich bin ${NAME}, IBAN DE02 1203 0000 0000 2020 51.`);
  await frame.locator("textarea").press("Enter");
  // Not sent straight away: the review opens first, and shows the name the
  // server could not find.
  await expect(frame.locator(".panel")).toBeVisible();
  await expect(frame.locator(".panel")).toContainText(NAME);
  expect(await sends()).toEqual([]);
  await frame.getByRole("button", { name: /Jetzt senden|Send like this/ }).click();
  await expect.poll(async () => (await sends()).length).toBe(1);
  expect((await sends())[0].body).not.toContain("2020 51");
  expect(await uploads()).toEqual([]);
});

test("while the name model loads nothing is sent, and the document can be tried again", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  await backendNames("loading");
  const page = await context.newPage();
  await page.goto(`${SITE}/new`);
  const frame = await waitForFrame(page);
  await expect(frame.locator(".status.bad")).toBeVisible({ timeout: 10_000 });

  await page.setInputFiles('[data-testid="file-upload"]', noteFile());
  await expect(frame.locator(".doc.error")).toBeVisible({ timeout: 15_000 });
  await frame.locator("textarea").fill(`Ich bin ${NAME}.`);
  await frame.locator("textarea").press("Enter");
  await page.waitForTimeout(500);
  expect(await sends()).toEqual([]);

  await backendNames("on");
  await frame
    .locator(".doc.error")
    .getByRole("button", { name: /Noch einmal|Try again/ })
    .click();
  await expect(frame.locator(".doc.ready")).toBeVisible({ timeout: 15_000 });
  expect(await uploads()).toEqual([]);
});

test("a document the name model failed on is not attached, though the server says it is up", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const page = await context.newPage();
  await page.goto(`${SITE}/new`);
  const frame = await waitForFrame(page);
  await expect(frame.locator(".status.ok")).toBeVisible({ timeout: 10_000 });
  await backendGlinerFails(true);

  await page.setInputFiles('[data-testid="file-upload"]', noteFile());
  await expect(frame.locator(".doc.error")).toContainText(/Namenserkennung|Name detection/, {
    timeout: 15_000,
  });
  // A typed message from the same failing pass is shown for review.
  await frame.locator("textarea").fill(`Ich bin ${NAME}.`);
  await frame.locator("textarea").press("Enter");
  await expect(frame.locator(".panel")).toBeVisible();
  expect(await sends()).toEqual([]);
  expect(await uploads()).toEqual([]);
});

test("text scrubbed while name detection was off is scrubbed again once it is back", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  await backendNames("off");
  const page = await context.newPage();
  await page.goto(`${SITE}/new`);
  const frame = await waitForFrame(page);
  await expect(frame.locator(".status.warn")).toBeVisible({ timeout: 10_000 });

  // The pre-scrub and the review both scrub this text while names are off.
  await frame.locator("textarea").fill(`Ich bin ${NAME}.`);
  await page.waitForTimeout(800);
  await frame.locator("textarea").press("Enter");
  await expect(frame.locator(".panel")).toBeVisible();
  await frame.getByRole("button", { name: /^(Abbrechen|Cancel)$/ }).click();
  await expect(frame.locator(".panel")).toBeHidden();

  // The operator turns name detection on. The same draft goes out now, and
  // must go out with the name redacted, review or not.
  await backendNames("on");
  await frame.locator("textarea").press("Enter");
  await expect
    .poll(async () => (await sends()).length > 0 || (await frame.locator(".panel").isVisible()))
    .toBe(true);
  if (await frame.locator(".panel").isVisible())
    await frame.getByRole("button", { name: /Jetzt senden|Send like this/ }).click();
  await expect.poll(async () => (await sends()).length).toBe(1);
  expect((await sends())[0].body).not.toContain("Beispielmann");
});
