/**
 * /scrub over an injected fetch, for callers outside the app (the browser
 * extension's service worker). Authenticates with a connect token, never with
 * cookies, and refuses redirects so a token is never sent to another origin.
 */

import type { ScrubEntity } from "./align";

export interface ScrubRequestOptions {
  language?: "auto" | "de" | "en";
  language_hint?: "de" | "en";
  always_redact?: string[];
  never_redact?: string[];
  disabled_types?: string[];
}

export interface ScrubResponse {
  scrubbed: string;
  entities: ScrubEntity[];
  metadata: {
    fallback_mode: boolean;
    processing_time_ms?: number;
    language_detected?: string;
    ner_used?: boolean;
    /** The name model scored the whole text; false when off, not loaded or failed. */
    gliner_used?: boolean;
  };
}

export interface HealthResponse {
  status: string;
  pii_ready?: boolean;
  ner_ready?: boolean;
  gliner_enabled?: boolean;
  gliner_loaded?: boolean;
  api_tokens_enabled?: boolean;
  version?: string;
}

export type ScrubErrorKind =
  "unreachable" | "timeout" | "unauthorized" | "too-large" | "rate-limited" | "server";

export class ScrubError extends Error {
  constructor(
    readonly kind: ScrubErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ScrubError";
  }
}

export interface ScrubClientConfig {
  fetch: typeof fetch;
  /** Origin plus API prefix, e.g. `https://quon.example.org/api`. */
  baseUrl: string;
  token: string;
  timeoutMs?: number;
}

function kindFor(status: number): ScrubErrorKind {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 413) return "too-large";
  if (status === 429) return "rate-limited";
  return "server";
}

export function createScrubClient(cfg: ScrubClientConfig) {
  const base = cfg.baseUrl.replace(/\/+$/, "");

  async function call<T>(path: string, init: RequestInit, timeoutMs: number): Promise<T> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await cfg.fetch(`${base}${path}`, {
        ...init,
        redirect: "error",
        credentials: "omit",
        signal: ctl.signal,
      });
    } catch (e) {
      if (ctl.signal.aborted) throw new ScrubError("timeout", `${path} timed out`);
      throw new ScrubError("unreachable", e instanceof Error ? e.message : String(e));
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      let detail = `${path} ${res.status}`;
      try {
        const body = await res.json();
        if (body && typeof body.detail === "string") detail = body.detail;
      } catch {
        // not JSON
      }
      throw new ScrubError(kindFor(res.status), detail, res.status);
    }
    return (await res.json()) as T;
  }

  return {
    scrub(text: string, options: ScrubRequestOptions = {}, timeoutMs = cfg.timeoutMs ?? 60_000) {
      return call<ScrubResponse>(
        "/scrub",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.token}`,
          },
          body: JSON.stringify({
            text,
            options: {
              language: "auto",
              show_entities: true,
              placeholder_style: "indexed",
              ...options,
            },
          }),
        },
        timeoutMs,
      );
    },
    health(timeoutMs = 5000) {
      return call<HealthResponse>("/health", { method: "GET" }, timeoutMs);
    },
  };
}

export type ScrubClient = ReturnType<typeof createScrubClient>;
