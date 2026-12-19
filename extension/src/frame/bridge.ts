/**
 * The frame's two channels: a runtime port to the service worker, and
 * postMessage to the content script in the parent page.
 *
 * Messages from the parent are accepted only with the tab's nonce, which the
 * page never sees: the page can post into this frame as well.
 */

import type { FrameEvent, FrameRequest, FromFrame, ToFrame } from "../shared/protocol";

type Distribute<T> = T extends unknown ? Omit<T, "q"> : never;

let port: chrome.runtime.Port | null = null;
let nonce: string | null = null;
const workerListeners = new Set<(ev: FrameEvent) => void>();
const pageListeners = new Set<(msg: ToFrame) => void>();

function connect() {
  port = chrome.runtime.connect({ name: "frame" });
  port.onMessage.addListener((ev: FrameEvent) => {
    if (ev.kind === "nonce") nonce = ev.nonce;
    for (const l of workerListeners) l(ev);
  });
  port.onDisconnect.addListener(() => {
    port = null;
    setTimeout(() => {
      connect();
      toWorker({ kind: "nonce" });
      toWorker({ kind: "status" });
    }, 300);
  });
}
connect();
toWorker({ kind: "nonce" });

export function toWorker(req: FrameRequest) {
  port?.postMessage(req);
}

export function onWorker(fn: (ev: FrameEvent) => void): () => void {
  workerListeners.add(fn);
  return () => workerListeners.delete(fn);
}

const parentOrigin = location.ancestorOrigins?.[0] ?? null;

export function toPage(msg: Distribute<FromFrame>) {
  if (!parentOrigin) return;
  window.parent.postMessage({ ...msg, q: "quon" }, parentOrigin);
}

export function onPage(fn: (msg: ToFrame) => void): () => void {
  pageListeners.add(fn);
  return () => pageListeners.delete(fn);
}

window.addEventListener("message", (e) => {
  if (e.source !== window.parent || e.origin !== parentOrigin) return;
  const msg = e.data as ToFrame;
  if (!msg || msg.q !== "quon" || !nonce || msg.nonce !== nonce) return;
  for (const l of pageListeners) l(msg);
});

/** Ask the worker to redact, resolve with the result or the failure. */
export function redact(
  text: string,
  textKind: "message" | "document",
  opts: {
    released?: string[];
    alwaysRedact?: string[];
    onProgress?: (done: number, total: number) => void;
  } = {},
): Promise<Extract<FrameEvent, { kind: "redacted" | "failed" }>> {
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const off = onWorker((ev) => {
      if (!("id" in ev) || ev.id !== id) return;
      if (ev.kind === "progress") return opts.onProgress?.(ev.done, ev.total);
      if (ev.kind === "redacted" || ev.kind === "failed") {
        off();
        resolve(ev);
      }
    });
    toWorker({
      kind: "redact",
      id,
      text,
      textKind,
      released: opts.released,
      alwaysRedact: opts.alwaysRedact,
    });
  });
}

/** Wait for the page's answer to a send or an attach. */
export function awaitPage<K extends "sent" | "attached">(
  kind: K,
  match: (m: Extract<ToFrame, { kind: K }>) => boolean,
  timeoutMs: number,
): Promise<Extract<ToFrame, { kind: K }> | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      off();
      resolve(null);
    }, timeoutMs);
    const off = onPage((m) => {
      if (m.kind !== kind) return;
      const mm = m as Extract<ToFrame, { kind: K }>;
      if (!match(mm)) return;
      clearTimeout(timer);
      off();
      resolve(mm);
    });
  });
}
