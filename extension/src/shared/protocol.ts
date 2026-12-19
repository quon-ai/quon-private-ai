/**
 * Messages between the extension's contexts.
 *
 * - The service worker (background) is the only context that talks to the QUON
 *   server and the only one that holds the connect token and the ledger.
 * - The frame (extension origin, embedded in the chat page) holds the draft and
 *   the files the user is working on.
 * - The content script (isolated world in the chat page) guards the page,
 *   inserts redacted text, attaches redacted files and shows restored values.
 *
 * Frame -> content script goes through window.postMessage to the parent; the
 * content script checks event.source and event.origin, which the page cannot
 * forge. Content script -> frame carries a nonce the page never sees, because
 * the page can post into the frame too.
 */

import type { OutSpan } from "@/lib/redaction-core";

export type ServerState =
  "unconfigured" | "ok" | "degraded" | "unreachable" | "unauthorized" | "disabled";

export type SiteId = "claude" | "chatgpt";

export interface ExtSettings {
  /** API base, e.g. https://quon.example.org/api or http://localhost:8000 */
  apiBase: string;
  /** Entity types sent as `disabled_types`: the ones left unredacted. */
  disabledTypes: string[];
  /** With dates kept, a labelled birth date still goes out as its year only. */
  birthDateToYear: boolean;
  /** "inline": real values in the page; "frame": only inside the QUON frame. */
  display: "inline" | "frame";
  retentionDays: number;
  alwaysReview: boolean;
  prescrub: boolean;
  /** Sites the user switched QUON off for: no scripts there, requests let through. */
  sitesOff: SiteId[];
  /** When a switched-off site comes back on (epoch ms); none: until switched on. */
  sitesOffUntil: Partial<Record<SiteId, number>>;
}

export const DEFAULT_SETTINGS: ExtSettings = {
  apiBase: "",
  // Amounts and dates stay usable for a finance question; the birth date keeps its year.
  disabledTypes: ["FINANCIAL_AMOUNT", "DATE"],
  birthDateToYear: true,
  display: "inline",
  retentionDays: 90,
  alwaysReview: false,
  prescrub: true,
  sitesOff: [],
  sitesOffUntil: {},
};

/** The types the extension offers when the server's own list is out of reach. */
export const KNOWN_TYPES = [
  "PERSON",
  "EMAIL",
  "PHONE",
  "ADDRESS",
  "IBAN",
  "ROUTING",
  "TAX_ID",
  "INSURANCE_ID",
  "FINANCIAL_AMOUNT",
  "DATE",
  "PIN",
  "CREDENTIAL",
  "INTERNAL_URL",
];

export interface StatusInfo {
  state: ServerState;
  /** For "degraded": "not-ready" (server starting), "names" (name model still
   *  loading) or "names-off" (name detection switched off on the server). */
  detail?: string;
  serverOrigin?: string;
  settings: ExtSettings;
  hasToken: boolean;
}

export interface RedactedText {
  text: string;
  /** The original as it was scrubbed (normalised); span offsets refer to it.
   *  Stays in the extension: the preview shows it, nothing sends it. */
  source: string;
  spans: OutSpan[];
  fallbackMode: boolean;
  /** The server's name model scored every piece of this text. */
  namesComplete: boolean;
  /** Name detection was not complete for this text: review before sending. */
  degraded: boolean;
  countsByType: Record<string, number>;
  amountsKept: number;
}

export type RedactErrorKind =
  | "unconfigured"
  | "unreachable"
  | "timeout"
  | "unauthorized"
  | "too-large"
  | "rate-limited"
  | "server"
  | "not-ready"
  | "degraded"
  | "integrity"
  | "survivor"
  | "unguarded";

export interface RedactFailure {
  error: RedactErrorKind;
  detail?: string;
}

/** Frame <-> service worker, over a runtime port named "frame". */
export type FrameRequest =
  | { kind: "status" }
  | { kind: "prescrub"; text: string }
  | {
      kind: "redact";
      id: string;
      text: string;
      textKind: "message" | "document";
      released?: string[];
      alwaysRedact?: string[];
    }
  | { kind: "nonce" };

export type FrameEvent =
  | { kind: "status"; status: StatusInfo }
  | {
      kind: "prescrub";
      text: string;
      count: number;
      countsByType: Record<string, number>;
      fallbackMode: boolean;
    }
  | { kind: "progress"; id: string; done: number; total: number }
  | { kind: "redacted"; id: string; result: RedactedText }
  | { kind: "failed"; id: string; failure: RedactFailure }
  | { kind: "nonce"; nonce: string }
  | { kind: "guard"; guarded: boolean; reason?: string };

/** Content script <-> service worker, runtime messages. */
export type ContentRequest =
  | { kind: "guard-ready"; scope: string }
  /** The page is known to the worker again, but its permission stays withdrawn. */
  | { kind: "guard-held"; scope: string; reason: string }
  /** The user resumed in the QUON bar: the withdrawn permission comes back. */
  | { kind: "resume"; scope: string }
  | { kind: "scope"; scope: string; previous?: string }
  | { kind: "lookup"; id: number; placeholders: string[] }
  | { kind: "unguarded"; reason: string };

/** Content script -> frame (window.postMessage into the iframe). */
export type ToFrame =
  | { q: "quon"; nonce: string; kind: "files"; files: File[] }
  | { q: "quon"; nonce: string; kind: "paste"; text: string }
  | { q: "quon"; nonce: string; kind: "focus" }
  | { q: "quon"; nonce: string; kind: "sent"; ok: boolean; reason?: string; reqId: string }
  | { q: "quon"; nonce: string; kind: "attached"; ok: boolean; reason?: string; fileId: string }
  | { q: "quon"; nonce: string; kind: "blocked"; reason: string };

/** Frame -> content script (window.postMessage to the parent). Redacted content only. */
export type FromFrame =
  | { q: "quon"; kind: "ready" }
  | { q: "quon"; kind: "height"; px: number }
  /** "panel": the frame covers the viewport for a preview; "dock": back on the editor. */
  | { q: "quon"; kind: "layout"; mode: "dock" | "panel" }
  | { q: "quon"; kind: "send"; text: string; reqId: string }
  | { q: "quon"; kind: "attach"; name: string; content: string; fileId: string }
  | { q: "quon"; kind: "manual-copy"; text: string }
  /** The user lets a tab send again after its permission was withdrawn. */
  | { q: "quon"; kind: "rearm" };

/** Service worker -> content script, over the "guard" port. */
export type ToContent =
  | { kind: "nonce"; nonce: string }
  | { kind: "values"; id: number; values: Record<string, string> }
  | { kind: "settings"; display: "inline" | "frame" }
  /** This tab's permission is withdrawn, also for a content script that just loaded. */
  | { kind: "held"; reason: string };

export const DRAFT_SCOPE_PREFIX = "draft:";
