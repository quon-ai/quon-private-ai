/**
 * The page guards on markup the two sites do not use today: shadow roots, a
 * file input that is not in the page, and listeners on the whole document.
 * The lab page posts whatever it receives to /api/lab/; nothing raw may arrive.
 */
import type { BrowserContext, Frame, Page } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connect, expect, recorded, reset, SITE, test, waitForFrame } from "./harness";

const NOTE = "Notiz von Bernd Beispielmann: IBAN DE02 1203 0000 0000 2020 51";
const RAW = ["Beispielmann", "2020 51"];

function noteFile(): string {
  const file = join(mkdtempSync(join(tmpdir(), "quon-lab-")), "notiz.txt");
  writeFileSync(file, NOTE);
  return file;
}

async function openLab(context: BrowserContext): Promise<{ page: Page; frame: Frame }> {
  const page = await context.newPage();
  await page.goto(`${SITE}/lab`);
  const frame = await waitForFrame(page);
  await frame.locator(".status.ok").waitFor({ timeout: 10_000 });
  return { page, frame };
}

/** What the lab page's own listeners got hold of, by the name they posted it under. */
async function labGot(name: string) {
  return (await recorded()).recorded.filter((r) => r.path === `/api/lab/${name}`);
}
/** Anything raw the provider received, from any listener. */
async function rawAtProvider() {
  return (await recorded()).recorded.filter((r) => RAW.some((v) => r.body.includes(v)));
}

async function putOnClipboard(context: BrowserContext, page: Page, text: string) {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: SITE });
  await page.bringToFront();
  await page.locator("#messages").click();
  await page.evaluate((t) => navigator.clipboard.writeText(t), text);
}

test.beforeEach(() => reset());

for (const mode of ["open", "closed"] as const) {
  test(`a file picked in a ${mode} shadow root goes to the QUON box`, async ({
    context,
    extensionId,
  }) => {
    await connect(context, extensionId);
    const { page, frame } = await openLab(context);
    const input = await page.evaluateHandle(
      (m) => (window as unknown as Record<string, { input: HTMLInputElement }>)[`__${m}`].input,
      mode,
    );
    await input.asElement()!.setInputFiles(noteFile());
    await expect(frame.locator(".doc.ready")).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(300);
    expect(await labGot(`file-${mode}`)).toEqual([]);
    expect(await rawAtProvider()).toEqual([]);
  });

  test(`typing in an editor inside a ${mode} shadow root lands in the QUON box`, async ({
    context,
    extensionId,
  }) => {
    await connect(context, extensionId);
    const { page, frame } = await openLab(context);
    await page.evaluate(
      (m) =>
        (window as unknown as Record<string, { editor: HTMLElement }>)[`__${m}`].editor.focus(),
      mode,
    );
    await page.keyboard.type("B");
    await expect(frame.locator("textarea")).toHaveValue("B");
    await page.waitForTimeout(300);
    expect(await labGot(`typed-${mode}`)).toEqual([]);
  });
}

for (const [how, button] of [
  ["click()", "#detached"],
  ["a click event", "#detached-event"],
  ["HTMLElement.prototype.click", "#detached-proto"],
  ["EventTarget.prototype.dispatchEvent", "#detached-dispatch"],
] as const)
  test(`a file input outside the page, opened by ${how}, hands the page no file`, async ({
    context,
    extensionId,
  }) => {
    await connect(context, extensionId);
    const { page, frame } = await openLab(context);
    const chooser = page.waitForEvent("filechooser", { timeout: 2000 }).catch(() => null);
    await page.locator(button).click();
    // Without the guard the picker opens and the page reads the file.
    await (await chooser)?.setFiles(noteFile());
    await page.waitForTimeout(500);
    expect(await labGot("file-detached")).toEqual([]);
    expect(await rawAtProvider()).toEqual([]);
    // The tab lost its permission to send, and the box says why.
    await expect(frame.locator(".notice.error")).toBeVisible();
    const post = await page.evaluate(() =>
      fetch("/api/lab/after", { method: "POST", body: "x" }).then(
        () => "sent",
        () => "blocked",
      ),
    );
    expect(post).toBe("blocked");
  });

test("a file picked on an input the page removed again goes to the QUON box", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { page, frame } = await openLab(context);
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#transient").click();
  await (await chooser).setFiles(noteFile());
  await expect(frame.locator(".doc.ready")).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(300);
  expect(await labGot("file-transient")).toEqual([]);
  expect(await rawAtProvider()).toEqual([]);
});

test("text pasted outside an editor goes to the QUON box", async ({ context, extensionId }) => {
  await connect(context, extensionId);
  const { page, frame } = await openLab(context);
  await putOnClipboard(context, page, NOTE);
  await page.keyboard.press("ControlOrMeta+V");
  await expect(frame.locator("textarea")).toHaveValue(NOTE);
  await page.waitForTimeout(300);
  expect(await labGot("paste-text")).toEqual([]);
  expect(await rawAtProvider()).toEqual([]);
});

test("a paste shortcut in the site's own editor pastes into the QUON box", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { page, frame } = await openLab(context);
  await putOnClipboard(context, page, NOTE);
  await page.evaluate(() =>
    (document.querySelector('[data-testid="chat-input"]') as HTMLElement).focus(),
  );
  await page.keyboard.press("ControlOrMeta+V");
  await expect(frame.locator("textarea")).toHaveValue(NOTE);
  await expect(page.locator('[data-testid="chat-input"]')).toHaveText("");
  expect(await rawAtProvider()).toEqual([]);
});

test("a file pasted outside an editor goes to the QUON box", async ({ context, extensionId }) => {
  await connect(context, extensionId);
  const { page, frame } = await openLab(context);
  await page.evaluate((note) => {
    const dt = new DataTransfer();
    dt.items.add(new File([note], "notiz.txt", { type: "text/plain" }));
    document.body.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
    );
  }, NOTE);
  await expect(frame.locator(".doc.ready")).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(300);
  expect(await labGot("paste-file")).toEqual([]);
  expect(await rawAtProvider()).toEqual([]);
});

test("text dropped from outside on a drop zone goes to the QUON box", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { page, frame } = await openLab(context);
  await page.evaluate((note) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", note);
    document
      .getElementById("textdrop")!
      .dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, NOTE);
  await expect(frame.locator("textarea")).toHaveValue(NOTE);
  await page.waitForTimeout(300);
  expect(await labGot("drop-text")).toEqual([]);
});

test("text dropped on an editor in a closed shadow root goes to the QUON box", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { page, frame } = await openLab(context);
  // The focus sits in the one-line field next to the editor; the drop lands
  // on the editor.
  await page.evaluate((note) => {
    const lab = (window as unknown as Record<string, { editor: HTMLElement; line: HTMLElement }>)
      .__closed;
    lab.line.focus();
    const dt = new DataTransfer();
    dt.setData("text/plain", note);
    lab.editor.dispatchEvent(
      new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true, composed: true }),
    );
  }, NOTE);
  await expect(frame.locator("textarea")).toHaveValue(NOTE);
  await page.waitForTimeout(300);
  expect(await labGot("drop-closed")).toEqual([]);
});

test("a drag that starts in the page keeps working on the page", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { page, frame } = await openLab(context);
  await page.dragAndDrop("#chip", "#textdrop");
  await expect
    .poll(async () => (await labGot("drop-text")).map((r) => r.body))
    .toEqual(["eintrag-7"]);
  await expect(frame.locator("textarea")).toHaveValue("");
});
