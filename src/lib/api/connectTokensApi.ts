/**
 * Connect tokens for the browser extension (/auth/tokens). A token can call
 * POST /scrub on this server and nothing else; the secret comes back once, in
 * the create response. Management itself runs on the session (cookie + CSRF).
 */

import type { HealthStatus } from "@/lib/quonApi";
import { apiFetch } from "./http";

export interface ConnectToken {
  id: string;
  label: string;
  /** Epoch milliseconds, like every server timestamp. */
  created_at: number;
  expires_at: number;
  last_used_at: number | null;
}

export interface CreatedConnectToken extends ConnectToken {
  /** `<id>.<secret>`, sent as `Authorization: Bearer <token>`. Shown once. */
  token: string;
}

export const connectTokensApi = {
  list: () => apiFetch<ConnectToken[]>("/auth/tokens"),
  create: (label: string) =>
    apiFetch<CreatedConnectToken>("/auth/tokens", {
      method: "POST",
      body: JSON.stringify({ label: label.trim() }),
    }),
  revoke: (id: string) =>
    apiFetch<{ ok: boolean }>(`/auth/tokens/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

/** True when the server accepts connect tokens. Older servers lack the field. */
export function connectTokensEnabled(health: HealthStatus | null): boolean {
  return (health as { api_tokens_enabled?: unknown } | null)?.api_tokens_enabled === true;
}

/** Whether a listed token can still be used, at `now` (epoch ms). */
export function isTokenExpired(token: ConnectToken, now: number): boolean {
  return token.expires_at <= now;
}
