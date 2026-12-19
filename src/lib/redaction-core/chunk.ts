/**
 * Cutting a long text into pieces for /scrub.
 *
 * Pieces concatenate back to exactly the original text. Cuts prefer a blank
 * line, then a line end, then whitespace. A single line longer than the limit
 * (pdf.js output is often one long line per page) is cut at the last whitespace
 * before the limit, so a name or an IBAN written without spaces is never split
 * by a cut. Only a run of `maxChars` without any whitespace is hard-sliced.
 */

export const SCRUB_PIECE_CHARS = 8000;

/** Index in `atom` at which to cut so the head is at most `maxChars` long. */
function cutIndex(atom: string, maxChars: number): number {
  const head = atom.slice(0, maxChars + 1);
  // Last whitespace at or before maxChars; the whitespace stays with the head.
  for (let i = Math.min(maxChars, head.length - 1); i > 0; i--) {
    if (/\s/.test(head[i])) return Math.min(i + 1, maxChars);
  }
  return maxChars;
}

export function splitForScrub(text: string, maxChars: number = SCRUB_PIECE_CHARS): string[] {
  if (text.length <= maxChars) return text.length ? [text] : [];
  // Atoms concatenate to the original: each line keeps its newline(s).
  const atoms: string[] = [];
  const re = /[^\n]*(?:\n+|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0] === "") break;
    atoms.push(m[0]);
    if (re.lastIndex >= text.length) break;
  }

  const pieces: string[] = [];
  let cur = "";
  const flush = () => {
    if (cur) pieces.push(cur);
    cur = "";
  };
  for (let atom of atoms) {
    while (atom.length > maxChars) {
      flush();
      const at = cutIndex(atom, maxChars);
      pieces.push(atom.slice(0, at));
      atom = atom.slice(at);
    }
    if (cur.length + atom.length > maxChars) flush();
    cur += atom;
  }
  flush();
  return pieces;
}

/** Start offsets of each piece in the original text. */
export function pieceOffsets(pieces: readonly string[]): number[] {
  const out: number[] = [];
  let at = 0;
  for (const p of pieces) {
    out.push(at);
    at += p.length;
  }
  return out;
}

/**
 * A window of about `radius` characters on each side of a cut, widened to
 * whitespace so it starts and ends on a word boundary. Scrubbed on its own, it
 * finds an entity that a cut separates: a value is detected in the window even
 * when neither piece holds all of it.
 */
export function boundaryWindow(
  text: string,
  cut: number,
  radius = 200,
): { start: number; end: number } {
  let start = Math.max(0, cut - radius);
  let end = Math.min(text.length, cut + radius);
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  while (end < text.length && !/\s/.test(text[end])) end++;
  return { start, end };
}
