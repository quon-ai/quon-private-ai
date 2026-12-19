/**
 * The selector contract for chatgpt.com; CONTRACT_VERSION names the day it was
 * checked against the live page. Nothing in the composer carries an id or a
 * test id: the form is marked data-chatgpt-composer, the editor is its
 * ProseMirror, the send button is the form's submit button (present only
 * while there is something to send, labelled in the UI language), and
 * documents go through the one file input without an accept filter; the
 * others take images.
 *
 * File tiles have no stable marker either, so attachments() returns none and
 * attachFile falls back to finding the tile by the file's name.
 */
import type { SiteAdapter } from "./types";

export const CONTRACT_VERSION = "chatgpt-2026-12-14";

const FORM = "form[data-chatgpt-composer]";

export const chatgpt: SiteAdapter = {
  id: "chatgpt",
  contract: CONTRACT_VERSION,
  composer: () =>
    document.querySelector<HTMLElement>(`${FORM} div.ProseMirror[contenteditable="true"]`) ??
    document.querySelector<HTMLElement>('#prompt-textarea[contenteditable="true"]'),
  composerBox() {
    const c = this.composer();
    if (!c) return null;
    return (c.closest("form") as HTMLElement | null) ?? c.parentElement;
  },
  sendButton: () =>
    document.querySelector<HTMLButtonElement>(`${FORM} button[type="submit"]`) ??
    document.querySelector<HTMLButtonElement>('button[data-testid="send-button"]'),
  fileInput: () =>
    document.querySelector<HTMLInputElement>(
      `${FORM} input[type="file"]:not([accept]), ${FORM} input[type="file"][accept=""]`,
    ),
  attachments: () => [],
  conversationId: () => /\/c\/([0-9a-f-]{36})/i.exec(location.pathname)?.[1] ?? null,
};
