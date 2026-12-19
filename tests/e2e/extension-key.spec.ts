// The path a user takes to connect the browser extension: create a key in
// Settings, use it as a bearer on POST /scrub, check that it opens nothing
// else, and revoke it. The harness backend runs with API_TOKENS_ENABLED=true.
import { type APIResponse, expect, request, test } from "@playwright/test";

import { API_PORT } from "../../playwright.config";
import { login, sharedCreds } from "./helpers/account";

const API = `http://localhost:${API_PORT}`;
// Synthetic values only.
const TEXT =
  "Hallo, hier ist Bernd Beispielmann aus Musterstadt. Meine Mail ist " +
  "bernd.beispielmann@example.test und die IBAN DE02120300000000202051.";

test("a key from Settings redacts over /scrub, opens nothing else, and dies when revoked", async ({
  page,
}) => {
  test.slow();

  // The card only shows when the server says it accepts connect keys.
  const health = await (await request.newContext()).get(`${API}/health`);
  expect((await health.json()).api_tokens_enabled).toBe(true);

  await login(page, sharedCreds());
  await page.goto("/settings");
  await expect(page.getByText("Browser extension", { exact: true })).toBeVisible({
    timeout: 30_000,
  });

  const label = `e2e key ${Date.now()}`;
  await page.getByLabel("Key name").fill(label);
  await page.getByRole("button", { name: "Create key" }).click();
  await expect(page.getByText("Copy the key now. It is shown only this once.")).toBeVisible();
  const keyField = page.getByLabel("Connect key").first();
  const key =
    (await keyField.inputValue().catch(() => "")) || ((await keyField.textContent()) ?? "");
  expect(key.length).toBeGreaterThan(30);

  // A context with no cookies at all: only the bearer speaks.
  const bare = await request.newContext();
  const auth = { Authorization: `Bearer ${key}` };
  const scrubAs = (headers?: Record<string, string>) =>
    bare.post(`${API}/scrub`, { headers, data: { text: TEXT, options: { language: "de" } } });

  // The key redacts.
  const scrub = await scrubAs(auth);
  expect(scrub.status()).toBe(200);
  const body = await scrub.json();
  expect(body.scrubbed).not.toContain("bernd.beispielmann@example.test");
  expect(body.scrubbed).not.toContain("DE02120300000000202051");

  // No credential, or a wrong secret on the right id: refused.
  expect((await scrubAs()).status()).toBe(401);
  const wrong = key.slice(0, -4) + (key.endsWith("AAAA") ? "BBBB" : "AAAA");
  expect((await scrubAs({ Authorization: `Bearer ${wrong}` })).status()).toBe(401);

  // On every route but /scrub the key gets exactly what a caller with no
  // credential gets. Some routes are public by design (/models, GET
  // /settings), so the invariant is "no different from anonymous", not
  // "refused".
  type Opts = { headers?: Record<string, string> };
  const routes: [string, (o: Opts) => Promise<APIResponse>][] = [
    ["GET /auth/me", (o) => bare.get(`${API}/auth/me`, o)],
    ["GET /auth/tokens", (o) => bare.get(`${API}/auth/tokens`, o)],
    ["POST /auth/tokens", (o) => bare.post(`${API}/auth/tokens`, { ...o, data: { label: "x" } })],
    ["GET /sync/changes", (o) => bare.get(`${API}/sync/changes?collection=chats&since=0`, o)],
    ["POST /sync/push", (o) => bare.post(`${API}/sync/push`, { ...o, data: { changes: [] } })],
    ["GET /models", (o) => bare.get(`${API}/models`, o)],
    ["GET /settings", (o) => bare.get(`${API}/settings`, o)],
    ["PUT /settings/pii", (o) => bare.put(`${API}/settings/pii`, { ...o, data: {} })],
    ["POST /chat", (o) => bare.post(`${API}/chat`, { ...o, data: { messages: [], model: "x" } })],
    ["GET /agents", (o) => bare.get(`${API}/agents`, o)],
    ["GET /mcp/servers", (o) => bare.get(`${API}/mcp/servers`, o)],
    ["GET /connectors/config", (o) => bare.get(`${API}/connectors/config`, o)],
    ["POST /feedback", (o) => bare.post(`${API}/feedback`, { ...o, data: { message: "x" } })],
    ["GET /admin/users", (o) => bare.get(`${API}/admin/users`, o)],
  ];
  for (const [name, call] of routes) {
    const anon = await call({});
    const keyed = await call({ headers: auth });
    const same = anon.status() === keyed.status() && (await anon.text()) === (await keyed.text());
    expect(same, `${name}: the key got ${keyed.status()}, anonymous got ${anon.status()}`).toBe(
      true,
    );
  }

  // Over the length limit: refused, not cut.
  const oversize = await bare.post(`${API}/scrub`, {
    headers: auth,
    data: { text: "a ".repeat(25_001), options: {} },
  });
  expect(oversize.status()).toBe(413);

  // After a reload the secret is gone from the page.
  await page.reload();
  const row = page.getByText(label);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel("Connect key")).toHaveCount(0);

  // Revoked in the UI, the key is dead.
  // Both browser projects share the account, so the row is found by its label.
  await page
    .locator("div")
    .filter({ has: row })
    .filter({ has: page.getByRole("button", { name: "Revoke" }) })
    .last()
    .getByRole("button", { name: "Revoke" })
    .click();
  await expect(page.getByText("Revoke key?")).toBeVisible();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByText(label)).toHaveCount(0, { timeout: 15_000 });
  expect((await scrubAs(auth)).status()).toBe(401);
});
