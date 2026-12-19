/** The selector contract for claude.ai; CONTRACT_VERSION names the day it was checked. */
import type { SiteAdapter } from "./types";

export const CONTRACT_VERSION = "claude-2026-12-14";

export const claude: SiteAdapter = {
  id: "claude",
  contract: CONTRACT_VERSION,
  composer: () =>
    document.querySelector<HTMLElement>('[data-testid="chat-input"][contenteditable="true"]') ??
    document.querySelector<HTMLElement>('div.ProseMirror[contenteditable="true"]'),
  composerBox() {
    const c = this.composer();
    if (!c) return null;
    return (c.closest("fieldset") as HTMLElement | null) ?? c.parentElement;
  },
  sendButton: () =>
    document.querySelector<HTMLButtonElement>('button[data-testid="chat-input-send"]') ??
    document.querySelector<HTMLButtonElement>(
      'button[aria-label="Send message"], button[aria-label="Nachricht senden"]',
    ),
  fileInput: () =>
    document.querySelector<HTMLInputElement>('input[type="file"][data-testid="file-upload"]') ??
    document.querySelector<HTMLInputElement>('input[type="file"]'),
  attachments: () => [...document.querySelectorAll('[data-testid="file-thumbnail"]')],
  conversationId: () => /^\/chat\/([0-9a-f-]{36})/i.exec(location.pathname)?.[1] ?? null,
};
