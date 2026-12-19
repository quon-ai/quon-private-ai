/**
 * What the extension needs from a chat site. Only placement and auto-send
 * depend on these selectors. Protection does not: the guards are generic and
 * the network default is deny. When a selector stops matching, the extension
 * falls back to manual mode (the redacted text goes to the clipboard) instead
 * of guessing.
 */
export interface SiteAdapter {
  id: string;
  contract: string;
  composer(): HTMLElement | null;
  /** The box the QUON frame is laid over. */
  composerBox(): HTMLElement | null;
  sendButton(): HTMLButtonElement | null;
  fileInput(): HTMLInputElement | null;
  /** File thumbnails anywhere on the page: in the composer and in sent messages. */
  attachments(): Element[];
  conversationId(): string | null;
}
