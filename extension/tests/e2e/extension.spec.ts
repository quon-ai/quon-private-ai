/**
 * The extension in a real Chromium against the fixture site and mock backend.
 * Every assertion about leaks reads what the fixture provider RECEIVED, not
 * what the page shows: that is the thing that must hold.
 */
import { jsPDF } from "jspdf";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BACKEND,
  backendDown,
  connect,
  expect,
  openSite,
  recorded,
  reset,
  selectInFrame,
  SITE,
  test,
  waitForFrame,
} from "./harness";

const NAME = "Bernd Beispielmann";
const IBAN = "DE02 1203 0000 0000 2020 51";
const MESSAGE = `Hallo, ich bin ${NAME}. Meine IBAN ist ${IBAN}, Mail bernd@beispiel.example.`;

function leaked(body: string) {
  return ["Beispielmann", "2020 51", "bernd@beispiel"].filter((v) => body.includes(v));
}

test.beforeEach(async () => {
  await reset();
  await backendDown(false);
});

test("a typed message reaches the site redacted; the answer shows the value on screen only", async ({
  context,
  extensionId,
}) => {
  expect(await connect(context, extensionId)).toMatch(/Verbunden|Connected/);
  const { page, frame } = await openSite(context);

  await frame.locator("textarea").fill(MESSAGE);
  await frame.locator("textarea").press("Enter");

  await expect
    .poll(async () => (await recorded()).recorded.filter((r) => r.path === "/api/send").length)
    .toBe(1);
  const sent = (await recorded()).recorded.find((r) => r.path === "/api/send")!;
  expect(leaked(sent.body)).toEqual([]);
  expect(sent.body).toContain("[PERSON_1]");
  expect(sent.body).toContain("[IBAN_1]");
  expect(sent.body).toContain("[EMAIL_1]");

  // The draft is gone from the frame, the site's composer is empty again.
  await expect(frame.locator("textarea")).toHaveValue("");
  await expect(page.locator('[data-testid="chat-input"]')).toHaveText("");
  // The status line reports what was redacted in the message just sent.
  await expect(frame.locator(".count")).toContainText(
    /Gesendet · [3-9] Angaben geschwärzt|Sent · [3-9] items redacted/,
  );

  // Re-hydration: the issued placeholder becomes a chip, an unknown one stays.
  const answer = page.locator('[data-testid="assistant-message"]');
  await expect(answer.locator('quon-v[data-placeholder="[PERSON_1]"]')).toHaveCount(1, {
    timeout: 10_000,
  });
  await expect(answer).toContainText("[PERSON_999]");

  // The probe: page scripts reading the answer still see placeholders only.
  const pageView = await page.evaluate(() => ({
    inner: document.body.innerText,
    text: document.body.textContent,
    html: document.body.innerHTML,
  }));
  expect(leaked(pageView.inner)).toEqual([]);
  expect(leaked(pageView.text ?? "")).toEqual([]);
  expect(leaked(pageView.html)).toEqual([]);
  await page.screenshot({ path: "test-results/rehydrated.png" });
});

test("each type can be switched off on the options page, like in QUON", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  const grid = options.locator(".type-grid");
  // The server's list, CUSTOM left out (it is the redact-as-well list, not a detector).
  await expect(grid.locator("input")).toHaveCount(14);
  await expect(grid).toContainText("LICENSE_PLATE");
  await expect(grid).not.toContainText(/Eigener Begriff|CUSTOM/);
  // The defaults keep amounts and dates; the birth date is still cut to the year.
  await expect(grid.getByLabel("Betrag")).not.toBeChecked();
  await expect(grid.getByLabel("Datum")).not.toBeChecked();
  await expect(options.getByLabel(/Geburtsdatum trotzdem aufs Jahr/)).toBeChecked();

  await grid.getByLabel("Name").uncheck();
  await expect(options.locator("fieldset.types small")).toHaveText(
    "Nicht geschwärzt: Betrag, Datum, Name. Diese Angaben gehen im Klartext an die KI.",
  );
  await options.reload();
  await expect(options.locator(".type-grid").getByLabel("Name")).not.toBeChecked();
  await options.screenshot({ path: "test-results/options-types.png", fullPage: true });
  await options.close();

  const { frame } = await openSite(context);
  await frame.locator("textarea").fill(MESSAGE);
  await frame.locator("textarea").press("Enter");
  await expect
    .poll(async () => (await recorded()).recorded.filter((r) => r.path === "/api/send").length)
    .toBe(1);
  const sent = JSON.parse((await recorded()).recorded.find((r) => r.path === "/api/send")!.body)
    .text as string;
  expect(sent).toContain(NAME);
  expect(sent).not.toContain("2020 51");
});

test("typing into the site's own composer goes to the QUON frame instead", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { page, frame } = await openSite(context);
  await page.evaluate(() =>
    (document.querySelector('[data-testid="chat-input"]') as HTMLElement).focus(),
  );
  await page.keyboard.type("B");
  await expect(page.locator('[data-testid="chat-input"]')).toHaveText("");
  await expect(frame.locator("textarea")).toHaveValue("B");
  expect((await recorded()).recorded).toEqual([]);
});

test("with the backend down nothing is sent and the draft stays", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { frame } = await openSite(context);
  await backendDown(true);
  await frame.locator("textarea").fill(MESSAGE);
  await frame.locator("textarea").press("Enter");
  await expect(frame.locator(".notice.error")).toBeVisible({ timeout: 15_000 });
  await expect(frame.locator("textarea")).toHaveValue(MESSAGE);
  expect((await recorded()).recorded).toEqual([]);
});

test("a wrong connect key is reported and blocks sending", async ({ context, extensionId }) => {
  // The options page must not say "connected" at any moment for a key the
  // server refuses: every text the status line shows is collected.
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await options.locator('input[type="url"]').fill(BACKEND);
  await options.locator('input[type="password"]').fill(`${"c".repeat(32)}.${"D".repeat(43)}`);
  await options.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __status: string[] }).__status = seen;
    new MutationObserver(() => {
      const text = document.querySelector(".status")?.textContent ?? "";
      if (seen.at(-1) !== text) seen.push(text);
    }).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
  });
  await options.locator('button[type="submit"]').click();
  await expect(options.locator(".status")).toContainText(/nicht angenommen|not accepted/);
  const shown = await options.evaluate(
    () => (window as unknown as { __status: string[] }).__status,
  );
  expect(shown.filter((text) => /^(Verbunden|Connected)/.test(text))).toEqual([]);
  await options.close();
  const page = await context.newPage();
  await page.goto(`${SITE}/new`);
  const frame = await (async () => {
    for (let i = 0; i < 100; i++) {
      const f = page.frames().find((fr) => fr.url().endsWith("/frame.html"));
      if (f) return f;
      await page.waitForTimeout(100);
    }
    throw new Error("no frame");
  })();
  await frame.locator("textarea").fill(MESSAGE);
  await frame.locator("textarea").press("Enter");
  await expect(frame.locator(".notice.error")).toBeVisible();
  expect((await recorded()).recorded.filter((r) => r.path === "/api/send")).toEqual([]);
});

test("a PDF is redacted on arrival, can be corrected in the preview, and is attached only when sending", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { page, frame } = await openSite(context);

  const doc = new jsPDF();
  doc.setFontSize(11);
  doc.text("Kontoauszug November 2026", 20, 20);
  doc.text(`Kontoinhaber: ${NAME}, Musterstraße 12, 12345 Musterstadt`, 20, 30);
  doc.text(`IBAN: ${IBAN}`, 20, 38);
  const rows = [
    ["Datum", "Buchung", "Betrag"],
    ["03.11.2026", "Miete Musterstraße 12", "-950,00"],
    ["15.11.2026", "Gehalt Beispiel GmbH", "3.210,55"],
    ["28.11.2026", `Überweisung an Erika Musterfrau`, "-120,00"],
  ];
  rows.forEach((r, i) => {
    doc.text(r[0], 20, 55 + i * 8);
    doc.text(r[1], 60, 55 + i * 8);
    doc.text(r[2], 160, 55 + i * 8);
  });
  const dir = mkdtempSync(join(tmpdir(), "quon-pdf-"));
  const file = join(dir, `Kontoauszug_${NAME.replace(" ", "_")}.pdf`);
  writeFileSync(file, Buffer.from(doc.output("arraybuffer")));

  await page.setInputFiles('[data-testid="file-upload"]', file);

  // Redacted, waiting for the message: nothing has reached the site yet.
  await expect(frame.locator(".doc.ready")).toBeVisible({ timeout: 30_000 });
  await expect(frame.locator(".doc.ready")).toContainText(/1 (Tabelle|table)/);
  expect((await recorded()).recorded.filter((r) => r.path === "/api/upload")).toHaveLength(0);

  // The preview shows the original pages with the redacted values marked.
  await frame.locator(".doc.ready button", { hasText: /Vorschau|Preview/ }).click();
  const panel = frame.locator(".panel");
  await expect(panel).toBeVisible();
  await expect(panel.locator(".pv-page canvas").first()).toBeVisible();
  await expect.poll(() => panel.locator(".pv-mark").count()).toBeGreaterThanOrEqual(4);
  await page.screenshot({ path: "test-results/preview-original.png" });

  // Redact a value the server did not find, by selecting it in the text view.
  await panel.getByRole("tab", { name: "Text" }).click();
  await selectInFrame(frame, ".pv-text", "Beispiel GmbH");
  await panel.locator(".sel-redact").click();
  await expect(panel.locator("mark.manual", { hasText: "Beispiel GmbH" }).first()).toBeVisible();

  // Release a value by clicking its mark; it stays marked, dashed.
  await panel.locator("mark.redacted", { hasText: "Erika Musterfrau" }).first().click();
  await expect(
    panel.locator("mark.released", { hasText: "Erika Musterfrau" }).first(),
  ).toBeVisible();
  await expect(panel.locator(".panel-count")).toContainText(/1 (freigegeben|released)/);
  await page.screenshot({ path: "test-results/preview-text.png" });

  await panel.getByRole("button", { name: /Fertig|Done/ }).click();
  await expect(panel).toBeHidden();

  // Sending attaches the corrected copy, then sends the message with it.
  await frame.locator("textarea").fill("Bitte werte den Kontoauszug aus.");
  await frame.locator("textarea").press("Enter");
  await expect
    .poll(async () => (await recorded()).recorded.filter((r) => r.path === "/api/send").length)
    .toBe(1);
  const uploads = (await recorded()).recorded.filter((r) => r.path === "/api/upload");
  expect(uploads).toHaveLength(1);
  expect(leaked(uploads[0].body)).toEqual([]);
  expect(uploads[0].body).not.toContain("Beispiel GmbH");
  expect(uploads[0].body).toContain("[CUSTOM_1]");
  expect(uploads[0].body).toContain("Erika Musterfrau");
  expect(uploads[0].body).toContain("[PERSON_1]");
  expect(uploads[0].body).toContain("| Datum | Buchung | Betrag |");
  const sent = JSON.parse((await recorded()).recorded.find((r) => r.path === "/api/send")!.body);
  expect(sent.attachments).toHaveLength(1);
  // Neither the original file name nor the original bytes reached the page.
  const saw = await page.evaluate(
    () => (window as unknown as { __siteSawFiles: { name: string }[] }).__siteSawFiles,
  );
  expect(saw.map((f) => f.name)).toEqual([
    expect.stringMatching(/^(Dokument|Document) 1 \(PDF\)\.md$/),
  ]);
  expect(uploads[0].path + uploads[0].body).not.toContain("Kontoauszug_Bernd");
});

test("a document alone can be sent, without a message", async ({ context, extensionId }) => {
  await connect(context, extensionId);
  const { frame } = await openSite(context);
  const dir = mkdtempSync(join(tmpdir(), "quon-txt-"));
  const file = join(dir, "notiz.txt");
  writeFileSync(file, `Notiz von ${NAME}: IBAN ${IBAN}`);
  await frame.page().setInputFiles('[data-testid="file-upload"]', file);
  await expect(frame.locator(".doc.ready")).toBeVisible({ timeout: 10_000 });
  await frame.getByRole("button", { name: /^(Senden|Send)$/ }).click();
  await expect
    .poll(async () => (await recorded()).recorded.filter((r) => r.path === "/api/send").length)
    .toBe(1);
  const upload = (await recorded()).recorded.find((r) => r.path === "/api/upload")!;
  expect(leaked(upload.body)).toEqual([]);
  await expect(frame.locator(".count")).toContainText(/Gesendet · 2 Angaben|Sent · 2 items/);

  // The sent message shows the file's thumbnail, as on the real site. A plain
  // message afterwards must not wait for that thumbnail to go away.
  await frame.locator("textarea").fill("Fass das bitte zusammen.");
  await frame.locator("textarea").press("Enter");
  await expect
    .poll(async () => (await recorded()).recorded.filter((r) => r.path === "/api/send").length)
    .toBe(2);
  await expect(frame.locator(".notice.error")).toHaveCount(0);
  await expect(frame.locator("textarea")).toHaveValue("");
});

test("in the message review a selection is redacted as well and a click releases a value", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { page, frame } = await openSite(context);
  await frame
    .locator("textarea")
    .fill(`${MESSAGE} Ich arbeite bei der Beispiel GmbH in Werkstadt.`);
  // The frame grows with the text and the page moves it; click once the pre-scrub
  // count is in, as a person would, not while it is still moving.
  await expect(frame.locator(".count")).toContainText(/werden geschwärzt|will be redacted/, {
    timeout: 30_000,
  });
  await frame.getByRole("button", { name: /^(Prüfen|Review)$/ }).click();
  const panel = frame.locator(".panel");
  await expect(panel).toBeVisible();
  // No PDF: the original text and what the AI sees.
  await expect(panel.getByRole("tab")).toHaveCount(2);

  await selectInFrame(frame, ".pv-text", "Werkstadt");
  await panel.locator(".sel-redact").click();
  await expect(panel.locator("mark.manual", { hasText: "Werkstadt" })).toBeVisible();
  await page.screenshot({ path: "test-results/review-message.png" });
  await panel.getByRole("tab", { name: /Was die KI sieht|What the AI sees/ }).click();
  await expect(panel.locator(".pv-sent")).toContainText("[CUSTOM_1]");
  await expect(panel.locator(".pv-sent")).not.toContainText("Werkstadt");
  await panel.getByRole("tab", { name: "Original" }).click();

  // Releasing the e-mail address through the list works the same as a click on the mark.
  // The box changes once the message is redacted again, so: click, then wait for the result.
  await panel
    .locator(".pv-list li", { hasText: "bernd@beispiel.example" })
    .locator("input")
    .click();
  await expect(panel.locator("mark.released", { hasText: "bernd@beispiel.example" })).toBeVisible();

  await panel.getByRole("button", { name: /Jetzt senden|Send like this/ }).click();
  await expect
    .poll(async () => (await recorded()).recorded.filter((r) => r.path === "/api/send").length)
    .toBe(1);
  const sent = JSON.parse((await recorded()).recorded.find((r) => r.path === "/api/send")!.body)
    .text as string;
  expect(sent).not.toContain("Werkstadt");
  expect(sent).toContain("[CUSTOM_1]");
  expect(sent).toContain("bernd@beispiel.example");
  expect(sent).toContain("[PERSON_1]");
  expect(sent).not.toContain("2020 51");
  await expect(panel).toBeHidden();
});

test("text a script puts into the composer is removed and nothing is sent", async ({
  context,
  extensionId,
}) => {
  await connect(context, extensionId);
  const { page, frame } = await openSite(context);
  await page.evaluate((name) => {
    const ed = document.querySelector('[data-testid="chat-input"]') as HTMLElement;
    ed.textContent = `Diktat: ${name}`;
  }, NAME);
  await expect(page.locator('[data-testid="chat-input"]')).toHaveText("", { timeout: 3000 });
  await expect(frame.locator(".notice.error")).toBeVisible();
  // The tab stays closed, however long the composer has been empty.
  await page.waitForTimeout(800);
  await expect(frame.locator(".status.bad")).toBeVisible();
  const post = () =>
    page.evaluate(() =>
      fetch("/api/draft", { method: "POST", body: "x" }).then(
        () => "sent",
        () => "blocked",
      ),
    );
  expect(await post()).toBe("blocked");
  // A reload does not open it either: the new page starts paused.
  await page.reload();
  const again = await waitForFrame(page);
  await expect(again.locator(".status.bad")).toContainText(/angehalten|paused/, {
    timeout: 10_000,
  });
  expect(await post()).toBe("blocked");
  // Only the button in the bar opens it again; then normal sending works.
  await again.getByRole("button", { name: /Fortsetzen|Resume/ }).click();
  await expect(again.locator(".status.ok")).toBeVisible();
  expect(await post()).toBe("sent");
  await again.locator("textarea").fill("Eine harmlose Frage.");
  await again.locator("textarea").press("Enter");
  await expect
    .poll(async () => (await recorded()).recorded.filter((r) => r.path === "/api/send").length)
    .toBe(1);
  expect(leaked((await recorded()).recorded.map((r) => r.body).join("\n"))).toEqual([]);
});

test("without the tab's allow rule the site cannot send anything", async ({
  context,
  extensionId,
  worker,
}) => {
  await connect(context, extensionId);
  const { page } = await openSite(context);
  await worker.evaluate(async () => {
    const rules = await chrome.declarativeNetRequest.getSessionRules();
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: rules.map((r) => r.id),
    });
  });
  const result = await page.evaluate(async () => {
    try {
      await fetch("/api/send", { method: "POST", body: JSON.stringify({ text: "raw" }) });
      return "sent";
    } catch {
      return "blocked";
    }
  });
  expect(result).toBe("blocked");
  expect((await recorded()).recorded).toEqual([]);
});

test("a new chat keeps its placeholders after it gets an id", async ({ context, extensionId }) => {
  await connect(context, extensionId);
  const { page, frame } = await openSite(context);
  await frame.locator("textarea").fill(`Ich bin ${NAME}.`);
  await frame.locator("textarea").press("Enter");
  await expect(page).toHaveURL(/\/chat\/[0-9a-f-]{36}$/);
  await expect(frame.locator("textarea")).toHaveValue("");
  await frame.locator("textarea").fill(`Noch einmal: ${NAME} und Erika Musterfrau.`);
  await frame.locator("textarea").press("Enter");
  await expect
    .poll(async () => (await recorded()).recorded.filter((r) => r.path === "/api/send").length)
    .toBe(2);
  const sends = (await recorded()).recorded
    .filter((r) => r.path === "/api/send")
    .map((r) => JSON.parse(r.body).text);
  expect(sends[0]).toBe("Ich bin [PERSON_1].");
  expect(sends[1]).toBe("Noch einmal: [PERSON_1] und [PERSON_2].");
  // Both answers are de-anonymised in the conversation that now has an id.
  await expect(page.locator('quon-v[data-placeholder="[PERSON_2]"]').first()).toBeAttached({
    timeout: 10_000,
  });
});
