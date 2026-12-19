/**
 * Content script entry. Runs at document_start in every frame of the chat site.
 *
 * Order matters: the guards go in first, before any script of the page runs,
 * then the network permission is requested; the frame comes once the editor
 * exists.
 */

import {
  DRAFT_SCOPE_PREFIX,
  type ContentRequest,
  type FromFrame,
  type ToContent,
} from "../shared/protocol";
import { attachFile, insertAndSend } from "./composer";
import { FrameHost } from "./frameHost";
import { hasForeignText, installGuards, norm, watchComposer, withBypass } from "./guards";
import { startRehydration } from "./rehydrate";
import { siteFor } from "./sites";

declare const __QUON_TEST__: boolean;
declare const __QUON_PROBE__: boolean;
const debug = (...a: unknown[]) => {
  if (__QUON_TEST__ || __QUON_PROBE__) console.debug("[quon]", ...a);
};

declare global {
  interface Window {
    __quonContent?: boolean;
  }
}

const isTop = window.top === window;

// An update re-injects this script into open tabs. The old copy is orphaned
// (its port is gone, so its network permission went with it); keep one copy.
if (!window.__quonContent) {
  window.__quonContent = true;
  main();
}

function main() {
  const site = siteFor(location);
  let nonce: string | null = null;
  let display: "inline" | "frame" = "inline";
  let expected: string | null = null;
  let manualText: string | null = null;
  const pendingFiles: File[] = [];
  const host = new FrameHost(() => nonce, onFrameMessage);
  host.retargetWith(() => site.composer()?.parentElement ?? null);

  installGuards({
    isOwnFrame: (el) => host.contains(el),
    onFiles(files) {
      if (!isTop) return; // a file inside a sub-frame is dropped, never forwarded
      if (host.mounted) host.post({ kind: "files", files });
      else pendingFiles.push(...files);
      host.focus();
    },
    onTextIntoPage(text) {
      if (!isTop) return;
      if (text) host.post({ kind: "paste", text });
      host.focus();
    },
    allow(e) {
      if (manualText === null) return false;
      const composer = site.composer();
      if (!composer || !(e.target instanceof Node) || !composer.contains(e.target)) return false;
      if (e instanceof ClipboardEvent) {
        const ok = norm(e.clipboardData?.getData("text/plain") ?? "") === norm(manualText);
        if (ok) expected = manualText;
        return ok;
      }
      // Enter sends what is in the composer: only the text we copied.
      if (e instanceof KeyboardEvent && e.key === "Enter" && !e.shiftKey) {
        return norm(composer.innerText) === norm(manualText);
      }
      return false;
    },
  });

  if (!isTop) return;

  // --- service worker port ---------------------------------------------------
  const draftScope = `${DRAFT_SCOPE_PREFIX}${site.id}:${crypto.randomUUID()}`;
  let scope = currentScope();
  let port: chrome.runtime.Port | null = null;
  let lookupId = 0;
  const lookups = new Map<number, (v: Record<string, string>) => void>();
  /** Why this tab's permission to send was withdrawn; null while it has it. */
  let withdrawn: string | null = null;

  function currentScope() {
    const id = site.conversationId();
    return id ? `${site.id}:${id}` : draftScope;
  }

  function send(msg: ContentRequest) {
    port?.postMessage(msg);
  }

  function connect() {
    try {
      port = chrome.runtime.connect({ name: "guard" });
    } catch {
      return; // extension context invalidated: this copy is orphaned
    }
    port.onMessage.addListener((msg: ToContent) => {
      debug("from worker", msg.kind);
      if (msg.kind === "nonce") {
        nonce = msg.nonce;
        host.flush();
      } else if (msg.kind === "values") {
        lookups.get(msg.id)?.(msg.values);
        lookups.delete(msg.id);
      } else if (msg.kind === "settings") {
        display = msg.display;
      } else if (msg.kind === "held") {
        withdrawn = msg.reason;
      }
    });
    port.onDisconnect.addListener(() => {
      port = null;
      nonce = null;
      for (const r of lookups.values()) r({});
      lookups.clear();
      // The worker restarted or the extension updated. Reconnect if we still can.
      setTimeout(() => {
        if (chrome.runtime?.id) connect();
      }, 250);
    });
    send(
      withdrawn ? { kind: "guard-held", scope, reason: withdrawn } : { kind: "guard-ready", scope },
    );
  }
  connect();

  // The tab stops sending until the user says so in the QUON frame. Nothing
  // here gives the permission back by itself: whatever put text or a file
  // past the guards may still be at work.
  function withdraw(reason: string) {
    withdrawn = reason;
    send({ kind: "unguarded", reason });
    host.post({ kind: "blocked", reason });
  }

  async function clearComposer() {
    const c = site.composer();
    if (!c) return;
    await withBypass(() => {
      c.focus();
      window.getSelection()?.selectAllChildren(c);
      document.execCommand("delete");
    });
  }
  setInterval(() => port?.postMessage({ kind: "ping" }), 20_000);

  // --- conversation scope ------------------------------------------------------
  const rehydration = startRehydration({
    root: () => document.body,
    skip: (node) => {
      const el = node instanceof Element ? node : node.parentElement;
      if (!el) return true;
      if (host.contains(el)) return true;
      if (el.closest('[contenteditable="true"], textarea, input')) return true;
      return false;
    },
    lookup: (placeholders) =>
      new Promise((resolve) => {
        if (!port) return resolve({});
        const id = ++lookupId;
        lookups.set(id, resolve);
        send({ kind: "lookup", id, placeholders });
        setTimeout(() => {
          if (lookups.delete(id)) resolve({});
        }, 3000);
      }),
    inline: () => display === "inline",
  });

  setInterval(() => {
    const next = currentScope();
    if (next === scope) return;
    const previous = scope;
    scope = next;
    send({ kind: "scope", scope: next, previous });
    if (!previous.startsWith(DRAFT_SCOPE_PREFIX)) rehydration.reset();
  }, 300);

  // --- a picker the guards could not have watched ----------------------------
  // page-guard.ts refused it. Nothing reached the page, but the site is doing
  // something the guards do not know, so the tab stops sending.
  document.addEventListener("quon-picker-refused", () => {
    debug("refused a file picker on an input outside the page");
    withdraw("file-picker");
  });

  // --- tripwire --------------------------------------------------------------
  watchComposer(
    () => site.composer(),
    () => expected,
    async () => {
      // The length only: this text is what must not be kept anywhere.
      debug("tripwire", (site.composer()?.innerText ?? "").length);
      withdraw("foreign-text");
      await clearComposer();
    },
  );

  // The site's own send button sends what is in its composer. A click on it is
  // fine with an empty composer (redacted attachments only) or with our text;
  // anything else is stopped. Our own click is untrusted and passes.
  window.addEventListener(
    "click",
    (e) => {
      if (!e.isTrusted) return;
      const btn = site.sendButton();
      const c = site.composer();
      if (!btn || !c || !(e.target instanceof Node) || !btn.contains(e.target)) return;
      if (!hasForeignText(c, expected ?? manualText)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      debug("blocked a send click");
      host.post({ kind: "blocked", reason: "foreign-text" });
    },
    true,
  );

  // --- frame -----------------------------------------------------------------
  const mountWhenReady = () => {
    const target = site.composer()?.parentElement ?? null;
    if (target && (!host.mounted || !host.follows(target))) {
      host.mount(target);
      if (pendingFiles.length) host.post({ kind: "files", files: pendingFiles.splice(0) });
    }
  };
  const startUi = () => {
    rehydration.start();
    mountWhenReady();
    setInterval(mountWhenReady, 500);
  };
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", startUi, { once: true });
  else startUi();

  let sending = false;
  async function onFrameMessage(msg: FromFrame) {
    debug("from frame", msg.kind);
    if (msg.kind === "send") {
      if (sending) return host.post({ kind: "sent", ok: false, reason: "busy", reqId: msg.reqId });
      sending = true;
      try {
        if (!port)
          return host.post({ kind: "sent", ok: false, reason: "unguarded", reqId: msg.reqId });
        const r = await insertAndSend(site, msg.text, (t) => (expected = t));
        debug("insertAndSend", JSON.stringify(r));
        host.post(
          r.ok
            ? { kind: "sent", ok: true, reqId: msg.reqId }
            : { kind: "sent", ok: false, reason: r.reason, reqId: msg.reqId },
        );
      } finally {
        sending = false;
      }
    } else if (msg.kind === "attach") {
      const ok = await attachFile(site, msg.name, msg.content);
      host.post(
        ok
          ? { kind: "attached", ok: true, fileId: msg.fileId }
          : { kind: "attached", ok: false, reason: "no-input", fileId: msg.fileId },
      );
    } else if (msg.kind === "rearm") {
      if (!withdrawn) return;
      await clearComposer();
      const c = site.composer();
      // Text that cannot be removed keeps the tab closed.
      if (c && hasForeignText(c, null)) return host.post({ kind: "blocked", reason: withdrawn });
      withdrawn = null;
      send({ kind: "resume", scope });
    } else if (msg.kind === "manual-copy") {
      manualText = msg.text;
      setTimeout(() => {
        if (manualText === msg.text) manualText = null;
      }, 120_000);
    }
  }
}
