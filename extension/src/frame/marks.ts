/**
 * What the preview marks in an original, and where.
 *
 * Marks match by value, not by offset: the same value is marked wherever it
 * occurs, which is also what the redaction does (one value, one placeholder),
 * and it lets the rendered PDF use the same marks as the extracted text,
 * whose spacing differs.
 */

import type { OutSpan } from "@/lib/redaction-core";

export type MarkState = "redacted" | "manual" | "released";

export interface Mark {
  value: string;
  type: string;
  state: MarkState;
  /** Ledger keys behind this value: what releasing it releases. */
  keys: string[];
}

/** A value the user released, kept with its spelling: ledger keys are
 *  normalised (lower case, a name's words sorted) and cannot be shown. */
export interface ReleasedValue {
  key: string;
  value: string;
  type: string;
}

export interface Selection {
  released: ReleasedValue[];
  alwaysRedact: string[];
}

export const EMPTY_SELECTION: Selection = { released: [], alwaysRedact: [] };

const fold = (s: string) => s.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();

export function buildMarks(spans: readonly OutSpan[], sel: Selection): Mark[] {
  const manual = new Set(sel.alwaysRedact.map(fold));
  const byValue = new Map<string, Mark>();
  for (const s of spans) {
    const v = fold(s.surface);
    if (!v) continue;
    const m = byValue.get(v);
    if (m) {
      if (!m.keys.includes(s.key)) m.keys.push(s.key);
      continue;
    }
    byValue.set(v, {
      value: s.surface,
      type: s.type,
      state: manual.has(v) ? "manual" : "redacted",
      keys: [s.key],
    });
  }
  for (const r of sel.released) {
    const v = fold(r.value);
    if (!v || byValue.has(v)) continue;
    byValue.set(v, { value: r.value, type: r.type, state: "released", keys: [r.key] });
  }
  // Longest first, so "Bernd Beispielmann" wins over "Beispielmann".
  return [...byValue.values()].sort((a, b) => b.value.length - a.value.length);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A value as a pattern: any whitespace run matches any other, and a value
 *  that starts or ends with a letter or digit does not match inside a word. */
function pattern(value: string): string {
  const body = value.trim().split(/\s+/).map(escapeRegExp).join("\\s+");
  const head = /^[\p{L}\p{N}]/u.test(value.trim()) ? "(?<![\\p{L}\\p{N}])" : "";
  const tail = /[\p{L}\p{N}]$/u.test(value.trim()) ? "(?![\\p{L}\\p{N}])" : "";
  return `${head}${body}${tail}`;
}

export function markRegex(marks: readonly Mark[]): RegExp | null {
  const parts = marks.filter((m) => m.value.trim()).map((m) => pattern(m.value));
  if (!parts.length) return null;
  try {
    return new RegExp(parts.map((p) => `(${p})`).join("|"), "giu");
  } catch {
    return null;
  }
}

export interface Segment {
  text: string;
  mark: Mark | null;
}

export function segment(text: string, marks: readonly Mark[]): Segment[] {
  const re = markRegex(marks);
  if (!re) return [{ text, mark: null }];
  const out: Segment[] = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    // The capture group that matched says which mark it is.
    const which = m.slice(1).findIndex((g) => g !== undefined);
    const mark = marks.filter((x) => x.value.trim())[which] ?? null;
    if (i > at) out.push({ text: text.slice(at, i), mark: null });
    out.push({ text: m[0], mark });
    at = i + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), mark: null });
  return out;
}

/** Clicking a mark: redacted or manual values are released, released ones redacted again. */
export function toggle(mark: Mark, sel: Selection): Selection {
  if (mark.state === "released") {
    return { ...sel, released: sel.released.filter((r) => !mark.keys.includes(r.key)) };
  }
  if (mark.state === "manual") {
    const v = fold(mark.value);
    return { ...sel, alwaysRedact: sel.alwaysRedact.filter((x) => fold(x) !== v) };
  }
  const added = mark.keys
    .filter((k) => !sel.released.some((r) => r.key === k))
    .map((key) => ({ key, value: mark.value, type: mark.type }));
  return { ...sel, released: [...sel.released, ...added] };
}

/** Selecting text to redact it as well. A released value goes back to redacted. */
export function addRedaction(value: string, sel: Selection): Selection {
  const v = fold(value);
  const released = sel.released.filter((r) => fold(r.value) !== v);
  if (sel.alwaysRedact.some((x) => fold(x) === v)) return { ...sel, released };
  return { released, alwaysRedact: [...sel.alwaysRedact, value.trim()] };
}
