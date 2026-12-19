import { afterEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
vi.mock("@/lib/platform", async (orig) => ({
  ...((await orig()) as object),
  http: () => ({ fetch: fetchMock }),
}));
vi.mock("@/lib/api/csrf", () => ({
  captureCsrf: () => {},
  csrfToken: () => "csrf-test",
}));

import { ApiError } from "./http";
import { connectTokensApi, connectTokensEnabled, isTokenExpired } from "./connectTokensApi";

afterEach(() => fetchMock.mockReset());

function respond(status: number, body: unknown) {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

function lastCall(): { url: string; init: RequestInit & { headers: Record<string, string> } } {
  const [url, init] = fetchMock.mock.calls.at(-1)!;
  return { url, init };
}

describe("connectTokensApi", () => {
  it("lists tokens with the session cookie", async () => {
    respond(200, []);
    await connectTokensApi.list();
    const { url, init } = lastCall();
    expect(url.endsWith("/auth/tokens")).toBe(true);
    expect(init.method).toBe("GET");
    expect(init.credentials).toBe("include");
    expect(init.headers["X-QUON-CSRF"]).toBeUndefined();
  });

  it("creates a token with a trimmed label and the CSRF header", async () => {
    respond(201, {
      id: "a".repeat(32),
      label: "Laptop",
      created_at: 1,
      expires_at: 2,
      last_used_at: null,
      token: `${"a".repeat(32)}.secret`,
    });
    const created = await connectTokensApi.create("  Laptop  ");
    const { init } = lastCall();
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ label: "Laptop" });
    expect(init.headers["X-QUON-CSRF"]).toBe("csrf-test");
    expect(created.token).toContain(".");
  });

  it("revokes by id with DELETE", async () => {
    respond(200, { ok: true });
    await connectTokensApi.revoke("abc/def");
    const { url, init } = lastCall();
    expect(url.endsWith("/auth/tokens/abc%2Fdef")).toBe(true);
    expect(init.method).toBe("DELETE");
    expect(init.headers["X-QUON-CSRF"]).toBe("csrf-test");
  });

  it("surfaces the limit as a 409 the card can name", async () => {
    respond(409, { detail: "too many connect tokens; revoke one first" });
    await expect(connectTokensApi.create("x")).rejects.toMatchObject({
      status: 409,
    } satisfies Partial<ApiError>);
  });
});

describe("connectTokensEnabled", () => {
  it("is true only for an explicit true from /health", () => {
    const base = { status: "ok", version: "1" };
    expect(connectTokensEnabled(null)).toBe(false);
    expect(connectTokensEnabled(base)).toBe(false);
    expect(connectTokensEnabled({ ...base, api_tokens_enabled: false } as never)).toBe(false);
    expect(connectTokensEnabled({ ...base, api_tokens_enabled: "true" } as never)).toBe(false);
    expect(connectTokensEnabled({ ...base, api_tokens_enabled: true } as never)).toBe(true);
  });
});

describe("isTokenExpired", () => {
  it("treats the expiry instant as expired, like the server", () => {
    const tok = { id: "x", label: "", created_at: 0, expires_at: 100, last_used_at: null };
    expect(isTokenExpired(tok, 99)).toBe(false);
    expect(isTokenExpired(tok, 100)).toBe(true);
  });
});
