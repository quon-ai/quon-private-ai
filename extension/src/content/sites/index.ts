import { chatgpt } from "./chatgpt";
import { claude } from "./claude";
import type { SiteAdapter } from "./types";

declare const __QUON_TEST__: boolean;

export const SITES: Record<string, SiteAdapter> = { "claude.ai": claude, "chatgpt.com": chatgpt };

/** For frames of the site that are not the chat itself (about:blank, sandboxes): guards only. */
const NONE: SiteAdapter = {
  id: "none",
  contract: "none",
  composer: () => null,
  composerBox: () => null,
  sendButton: () => null,
  fileInput: () => null,
  attachments: () => [],
  conversationId: () => null,
};

/** The adapter for this page; the test fixture serves ChatGPT's shape under /gpt. */
export function siteFor(loc: Location): SiteAdapter {
  if (__QUON_TEST__ && loc.hostname === "localhost")
    return loc.pathname.startsWith("/gpt") ? chatgpt : claude;
  return SITES[loc.hostname] ?? NONE;
}
