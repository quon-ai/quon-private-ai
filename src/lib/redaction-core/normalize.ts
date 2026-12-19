import { escapePlaceholderLiterals } from "./placeholders";

export type TextKind = "message" | "document";

/**
 * Prepare text for detection. Extraction artefacts hide a value from both the
 * detector and the client sweep: a soft hyphen or a zero-width space inside a
 * name, a word hyphenated across a line break, an "fi" ligature. Typed messages
 * only lose invisible characters; documents are also NFKC-folded and have
 * hyphenated line breaks joined.
 *
 * The result is what is scrubbed, aligned and sent. Nothing maps back to the
 * un-normalised input, so the outgoing text is the normalised one.
 */
export function normalizeForScrub(text: string, kind: TextKind): string {
  let t = text;
  if (kind === "document") t = t.normalize("NFKC");
  t = t.replace(/\u00AD/g, "").replace(/[\u200B-\u200D\u2060\uFEFF]/g, "");
  t = t.replace(/[\u00A0\u202F]/g, " ");
  if (kind === "document") {
    t = t.replace(/\r\n?/g, "\n");
    t = t.replace(/(\p{L})-[ \t]*\n[ \t]*(\p{Ll})/gu, "$1$2");
  }
  return escapePlaceholderLiterals(t);
}
