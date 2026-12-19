/**
 * The extension against the real scrubber. Synthetic text only; the values
 * are invented and shaped like real ones.
 */
import { connect, expect, openSite, recorded, reset, selectInFrame, test } from "../e2e/harness";

const MESSAGE =
  "Hallo, ich bin Bernd Beispielmann, geboren am 14.03.1968, wohnhaft Musterstraße 12, 12345 Musterstadt. " +
  "Meine IBAN ist DE02 1203 0000 0000 2020 51, erreichbar unter bernd.beispielmann@example.org. " +
  "Wie groß ist meine Rentenlücke, wenn ich 2.450 Euro netto brauche?";

test.beforeEach(() => reset());

test("a German message is redacted by the real scrubber before the site gets it", async ({
  context,
  extensionId,
}) => {
  expect(await connect(context, extensionId)).toMatch(/Verbunden|Connected/);
  const { page, frame } = await openSite(context);
  const t0 = Date.now();
  await frame.locator("textarea").fill(MESSAGE);
  await frame.locator("textarea").press("Enter");
  await expect
    .poll(async () => (await recorded()).recorded.filter((r) => r.path === "/api/send").length, {
      timeout: 30_000,
    })
    .toBe(1);
  const elapsed = Date.now() - t0;
  const sent = JSON.parse((await recorded()).recorded.find((r) => r.path === "/api/send")!.body)
    .text as string;
  console.log(`sent after ${elapsed} ms: ${sent}`);
  for (const v of ["Beispielmann", "Musterstraße", "2020 51", "example.org", "14.03."])
    expect(sent).not.toContain(v);
  // Finance profile: the amount stays, the birth date keeps its year.
  expect(sent).toContain("2.450 Euro");
  expect(sent).toContain("1968");
  await expect(frame.locator(".count")).toContainText(
    /Gesendet · [4-9] Angaben geschwärzt|Sent · [4-9] items redacted/,
  );
  await expect(page.locator("quon-v").first()).toBeAttached({ timeout: 10_000 });
});

test("a word selected in the review is redacted by the real scrubber as well", async ({
  context,
  extensionId,
}) => {
  expect(await connect(context, extensionId)).toMatch(/Verbunden|Connected/);
  const { frame } = await openSite(context);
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
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await selectInFrame(frame, ".pv-text", "Beispiel GmbH");
  await panel.locator(".sel-redact").click();
  await expect(panel.locator("mark.manual", { hasText: "Beispiel GmbH" })).toBeVisible({
    timeout: 30_000,
  });
  await panel.getByRole("button", { name: /Jetzt senden|Send like this/ }).click();
  await expect
    .poll(async () => (await recorded()).recorded.filter((r) => r.path === "/api/send").length, {
      timeout: 30_000,
    })
    .toBe(1);
  const sent = JSON.parse((await recorded()).recorded.find((r) => r.path === "/api/send")!.body)
    .text as string;
  console.log(`sent: ${sent}`);
  expect(sent).not.toContain("Beispiel GmbH");
  expect(sent).toMatch(/\[CUSTOM_\d+\]/);
});
