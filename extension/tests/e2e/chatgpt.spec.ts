/**
 * The same guarantees on a site shaped like chatgpt.com (fixture under /gpt):
 * a different editor, a send button that is disabled while empty, uploads that
 * go to a storage endpoint before the message refers to them.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { backendDown, connect, expect, openSite, recorded, reset, test } from "./harness";

const NAME = "Bernd Beispielmann";
const IBAN = "DE02 1203 0000 0000 2020 51";
const MESSAGE = `Hallo, ich bin ${NAME}. Meine IBAN ist ${IBAN}, Mail bernd@beispiel.example.`;
const leaked = (body: string) =>
  ["Beispielmann", "2020 51", "bernd@beispiel"].filter((v) => body.includes(v));
test.beforeEach(async () => {
  await reset();
  await backendDown(false);
});

const sends = async () => (await recorded()).recorded.filter((r) => r.path === "/api/send");

test("chatgpt: a typed message goes out redacted and the answer shows the values on screen", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { page, frame } = await openSite(context, "/gpt");
  await frame.locator("textarea").fill(MESSAGE);
  await frame.locator("textarea").press("Enter");
  await expect.poll(async () => (await sends()).length).toBe(1);
  const sent = (await sends())[0].body;
  expect(leaked(sent)).toEqual([]);
  expect(sent).toContain("[PERSON_1]");
  await expect(page).toHaveURL(/\/gpt\/c\/[0-9a-f-]{36}$/);
  await expect(page.locator("form div.ProseMirror")).toHaveText("");
  const answer = page.locator('[data-message-author-role="assistant"]');
  await expect(answer.locator('quon-v[data-placeholder="[PERSON_1]"]')).toHaveCount(1, {
    timeout: 10_000,
  });
  expect(leaked(await page.evaluate(() => document.body.innerHTML))).toEqual([]);
  await page.screenshot({ path: "test-results/chatgpt-rehydrated.png" });
});

test("chatgpt: typing into the site's own composer goes to the QUON frame", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { page, frame } = await openSite(context, "/gpt");
  // The frame covers the editor; a script focusing it and typing is caught anyway.
  await page.evaluate(() => document.querySelector<HTMLElement>("form div.ProseMirror")!.focus());
  await page.keyboard.type("Bernd");
  await expect(page.locator("form div.ProseMirror")).toHaveText("");
  expect(await sends()).toHaveLength(0);
  await expect(frame.locator("textarea")).toBeVisible();
});

test("chatgpt: a document is uploaded redacted with the message, and a later message still sends", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { page, frame } = await openSite(context, "/gpt");
  const file = join(
    mkdtempSync(join(tmpdir(), "quon-gpt-")),
    `Notiz_${NAME.replace(" ", "_")}.txt`,
  );
  writeFileSync(file, `Notiz von ${NAME}, IBAN ${IBAN}, Musterstraße 12.`);
  await page.setInputFiles("form input[type=file]:not([accept])", file);
  await expect(frame.locator(".doc.ready")).toBeVisible({ timeout: 10_000 });
  expect((await recorded()).recorded.filter((r) => r.path === "/api/upload")).toHaveLength(0);

  await frame.locator("textarea").fill("Fass die Notiz zusammen.");
  await frame.locator("textarea").press("Enter");
  await expect.poll(async () => (await sends()).length).toBe(1);
  const all = (await recorded()).recorded;
  const upload = all.find((r) => r.path === "/api/upload")!;
  expect(leaked(upload.body + all.map((r) => r.body).join(""))).toEqual([]);
  expect(upload.body).toContain("[PERSON_1]");
  expect(JSON.parse((await sends())[0].body).attachments).toHaveLength(1);
  const saw = await page.evaluate(
    () => (window as unknown as { __siteSawFiles: { name: string }[] }).__siteSawFiles,
  );
  expect(saw.map((f) => f.name)).toEqual([
    expect.stringMatching(/^(Dokument|Document) 1 \(TEXT\)\.md$/i),
  ]);

  // The sent message shows the file's tile; the next message must not wait for it.
  await frame.locator("textarea").fill("Danke!");
  await frame.locator("textarea").press("Enter");
  await expect.poll(async () => (await sends()).length).toBe(2);
  await expect(frame.locator(".notice.error")).toHaveCount(0);
});

test("chatgpt: the site's own \u201e+\u201c menu opens, and a file picked there is redacted", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { page, frame } = await openSite(context, "/gpt");
  const file = join(mkdtempSync(join(tmpdir(), "quon-gpt-")), "Notiz.txt");
  writeFileSync(file, `Notiz von ${NAME}.`);

  await page.getByRole("button", { name: "Dateien und mehr hinzufügen" }).click();
  const item = page.getByRole("menuitem", { name: "Fotos & Dateien hinzufügen" });
  await expect(item).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await item.click();
  await (await chooser).setFiles(file);
  await expect(frame.locator(".doc.ready")).toBeVisible({ timeout: 10_000 });
  expect((await recorded()).recorded.filter((r) => r.path === "/api/upload")).toHaveLength(0);
});

test("chatgpt: the QUON box follows the composer the site renders anew, and a new chat needs no reload", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { page, frame } = await openSite(context, "/gpt");
  const renders = () =>
    page.evaluate(() => (window as unknown as { __composerRenders: number }).__composerRenders);
  const box = frame.locator("textarea");

  await box.fill(MESSAGE);
  await box.press("Enter");
  await expect.poll(async () => (await sends()).length).toBe(1);
  // The box takes the next message once this one is through (it empties).
  await expect(box).toHaveValue("");
  // The first message moved the page to /c/<id> with a brand-new composer.
  expect(await renders()).toBe(2);
  await expect(box).toBeVisible();
  await box.fill("Und was heißt das für mich?");
  await box.press("Enter");
  await expect.poll(async () => (await sends()).length).toBe(2);
  await expect(box).toHaveValue("");

  // Someone is typing in the box when the site swaps its composer: the box
  // must not vanish for a moment, which would take their focus with it.
  await box.focus();
  const hiddenFrames = await page.evaluate(
    () =>
      new Promise<number>((done) => {
        document.getElementById("new-chat")!.click();
        let n = 0;
        let hidden = 0;
        const tick = () => {
          const h = document.querySelector("quon-frame-host");
          if (!h || getComputedStyle(h).display === "none") hidden++;
          if (++n < 40) requestAnimationFrame(tick);
          else done(hidden);
        };
        requestAnimationFrame(tick);
      }),
  );
  expect(hiddenFrames).toBe(0);
  expect(await renders()).toBe(3);
  expect(await frame.evaluate(() => document.activeElement?.tagName)).toBe("TEXTAREA");
  await expect(box).toBeVisible();
  await box.fill("Neue Frage, neuer Chat.");
  await box.press("Enter");
  await expect.poll(async () => (await sends()).length).toBe(3);
  await expect(frame.locator(".notice.error")).toHaveCount(0);
});
