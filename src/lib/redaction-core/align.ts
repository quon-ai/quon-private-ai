/**
 * Recover where each placeholder in a scrubbed text came from.
 *
 * /scrub returns the scrubbed text and an entity list without offsets. Walking
 * the scrubbed text against the original gives every placeholder its exact
 * source span, and doubles as the structural check: if the literal text
 * between placeholders does not match the original, or a placeholder covers
 * text that is not its entity's value, the result is rejected. That catches a
 * truncated response, a server that changed the text, and a placeholder that
 * points at the wrong value, with one rule.
 */

import { normalizeRedactValue } from "./spans";

export interface ScrubEntity {
  type: string;
  value: string;
  placeholder: string;
  confidence: number;
}

export interface SourceSpan {
  start: number;
  end: number;
  /** The placeholder the server wrote for this span (local to one /scrub call). */
  localPlaceholder: string;
  /** Label inside the placeholder (`PERSON` in `[PERSON_1]`). */
  label: string;
  type: string;
  confidence: number;
  /** The text the span covers in the original. */
  surface: string;
}

export class AlignmentError extends Error {
  constructor(readonly reason: string) {
    super(`scrub result does not match the text that was sent: ${reason}`);
    this.name = "AlignmentError";
  }
}

const TOKEN_RE = /\[([A-Z]+)_(\d+)\]/g;

function fold(s: string): string {
  return s.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Does `surface` (from the original) stand for an entity whose value is `value`? */
export function surfaceMatches(surface: string, value: string, type: string): boolean {
  const variants = [surface, normalizeRedactValue(surface)];
  const v = fold(normalizeRedactValue(value));
  for (const s of variants) {
    const f = fold(s);
    if (f === v) return true;
    if (f.replace(/\s/g, "") === v.replace(/\s/g, "")) return true;
    if (type === "PHONE" || type === "IBAN") {
      const a = f.replace(/\D/g, "");
      const b = v.replace(/\D/g, "");
      if (a.length >= 6 && a === b) return true;
    }
  }
  return false;
}

type Segment = { kind: "text"; text: string } | { kind: "ph"; token: string; label: string };

function segments(scrubbed: string): Segment[] {
  const out: Segment[] = [];
  let at = 0;
  for (const m of scrubbed.matchAll(TOKEN_RE)) {
    const i = m.index ?? 0;
    if (i > at) out.push({ kind: "text", text: scrubbed.slice(at, i) });
    out.push({ kind: "ph", token: m[0], label: m[1] });
    at = i + m[0].length;
  }
  if (at < scrubbed.length) out.push({ kind: "text", text: scrubbed.slice(at) });
  return out;
}

export function alignScrubbed(
  original: string,
  scrubbed: string,
  entities: readonly ScrubEntity[],
): SourceSpan[] {
  const byPlaceholder = new Map<string, ScrubEntity>();
  for (const e of entities) byPlaceholder.set(e.placeholder, e);

  const segs = segments(scrubbed);
  const spans: SourceSpan[] = [];
  let pos = 0;

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.kind === "text") {
      if (original.slice(pos, pos + seg.text.length) !== seg.text) {
        throw new AlignmentError(`text differs at offset ${pos}`);
      }
      pos += seg.text.length;
      continue;
    }

    const entity = byPlaceholder.get(seg.token);
    if (!entity) throw new AlignmentError(`${seg.token} has no entity`);
    const next = segs[i + 1];
    let end = -1;

    if (!next) {
      end = original.length;
      if (!surfaceMatches(original.slice(pos, end), entity.value, entity.type)) end = -1;
    } else if (next.kind === "text") {
      // The span ends where the following literal text starts; take the first
      // position that makes the covered text equal to the entity value.
      let j = original.indexOf(next.text, pos + 1);
      while (j !== -1) {
        if (surfaceMatches(original.slice(pos, j), entity.value, entity.type)) {
          end = j;
          break;
        }
        j = original.indexOf(next.text, j + 1);
      }
    } else {
      // Two placeholders back to back: the first covers exactly its value.
      const len = normalizeRedactValue(entity.value).length;
      if (len > 0 && surfaceMatches(original.slice(pos, pos + len), entity.value, entity.type)) {
        end = pos + len;
      }
    }

    if (end <= pos) {
      throw new AlignmentError(`${seg.token} does not cover its value at offset ${pos}`);
    }
    spans.push({
      start: pos,
      end,
      localPlaceholder: seg.token,
      label: seg.label,
      type: entity.type,
      confidence: entity.confidence,
      surface: original.slice(pos, end),
    });
    pos = end;
  }

  if (pos !== original.length) {
    throw new AlignmentError(`${original.length - pos} characters missing at the end`);
  }
  return spans;
}
