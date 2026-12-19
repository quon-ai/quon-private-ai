/**
 * Redact one text (a typed message or an extracted document) for sending.
 *
 * Order, and why:
 *  1. normalise, so artefacts cannot hide a value;
 *  2. scrub in pieces cut at whitespace, plus a window around every cut, so a
 *     value split by a cut is still detected;
 *  3. align every piece with its source (the structural check, align.ts);
 *  4. give each detected value its conversation placeholder (ledger.ts);
 *  5. sweep the text for every value the conversation already knows, so a name
 *     detected in running text is also redacted in a table cell where the
 *     detector missed it, and the same person is one placeholder in all files;
 *  6. render from the source spans; check that no known value survived.
 *
 * Every failure throws. Callers send nothing on a throw.
 */

import { alignScrubbed, type ScrubEntity, type SourceSpan } from "./align";
import { boundaryWindow, pieceOffsets, splitForScrub, SCRUB_PIECE_CHARS } from "./chunk";
import { ConversationLedger, ledgerKey } from "./ledger";
import { normalizeForScrub, type TextKind } from "./normalize";
import { countAmounts, findBirthDates, type Policy } from "./policy";
import { findSpansJs, verifyRedactions } from "./spans";

export interface ScrubPieceResult {
  scrubbed: string;
  entities: ScrubEntity[];
  metadata: { fallback_mode: boolean; gliner_used?: boolean };
}

export type ScrubFn = (text: string) => Promise<ScrubPieceResult>;

export interface OutSpan {
  start: number;
  end: number;
  type: string;
  /** The conversation placeholder, or null for a span rendered in clear form
   *  by policy (a birth date reduced to its year). */
  placeholder: string | null;
  surface: string;
  /** What the span is replaced with in the outgoing text. */
  replacement: string;
  confidence: number;
  source: "server" | "sweep" | "policy";
  key: string;
}

export interface RedactInput {
  text: string;
  kind: TextKind;
  scrub: ScrubFn;
  ledger: ConversationLedger;
  policy: Policy;
  /** Ledger keys the user released for this text: sent in clear. */
  released?: ReadonlySet<string>;
  /** User terms that must not survive (manual redaction). */
  alwaysRedact?: readonly string[];
  pieceChars?: number;
  onProgress?: (done: number, total: number) => void;
}

export interface RedactOutput {
  /** The text that is sent. */
  text: string;
  /** The normalised source the spans refer to. */
  source: string;
  spans: OutSpan[];
  fallbackMode: boolean;
  /** Every scrubbed piece came back with the name model's full pass. A server
   *  that does not say counts as one without it. */
  namesComplete: boolean;
  countsByType: Record<string, number>;
  amountsKept: number;
}

export class SurvivorError extends Error {
  constructor(readonly term: string) {
    super("a known value is still in the outgoing text");
    this.name = "SurvivorError";
  }
}

/** Sweep values shorter than this are not swept: "Ver" or "Bo" would hit inside
 *  ordinary words and eat numbers next to them. */
export const MIN_SWEEP_LENGTH = 4;

function overlaps(a: { start: number; end: number }, b: { start: number; end: number }) {
  return a.start < b.end && b.start < a.end;
}

function addIfFree<T extends { start: number; end: number }>(list: T[], span: T): boolean {
  if (list.some((s) => overlaps(s, span))) return false;
  list.push(span);
  return true;
}

/** Occurrences of `value` in `text`, including a German or English genitive
 *  ("Müllers", "Müller's"), as spans over the value itself. */
export function sweepSpans(text: string, value: string): Array<[number, number]> {
  const out = findSpansJs(text, value);
  for (const suffix of ["s", "'s", "\u2019s"]) {
    for (const [s, e] of findSpansJs(text, value + suffix)) {
      const end = e - suffix.length;
      if (!out.some(([a, b]) => a === s && b === end)) out.push([s, end]);
    }
  }
  return out;
}

export async function redactText(input: RedactInput): Promise<RedactOutput> {
  const source = normalizeForScrub(input.text, input.kind);
  const pieces = splitForScrub(source, input.pieceChars ?? SCRUB_PIECE_CHARS);
  const offsets = pieceOffsets(pieces);
  const cuts = offsets.slice(1);
  const total = pieces.length + cuts.length;
  let done = 0;
  let fallbackMode = false;
  let namesComplete = true;

  const scrubAligned = async (text: string, offset: number): Promise<SourceSpan[]> => {
    const r = await input.scrub(text);
    fallbackMode ||= r.metadata.fallback_mode;
    namesComplete &&= r.metadata.gliner_used === true;
    const spans = alignScrubbed(text, r.scrubbed, r.entities);
    input.onProgress?.(++done, total);
    return spans.map((s) => ({ ...s, start: s.start + offset, end: s.end + offset }));
  };

  let detected: SourceSpan[] = [];
  for (let i = 0; i < pieces.length; i++) {
    detected.push(...(await scrubAligned(pieces[i], offsets[i])));
  }
  for (const cut of cuts) {
    const w = boundaryWindow(source, cut);
    const found = await scrubAligned(source.slice(w.start, w.end), w.start);
    for (const s of found) {
      if (!(s.start < cut && cut < s.end)) continue;
      // A value across the cut beats the fragments the pieces saw of it.
      detected = detected.filter((d) => !overlaps(d, s));
      detected.push(s);
    }
  }

  const spans: OutSpan[] = [];
  for (const s of detected) {
    const entry = input.ledger.assign(s.type, s.label, s.surface);
    spans.push({
      start: s.start,
      end: s.end,
      type: s.type,
      placeholder: entry.placeholder,
      surface: s.surface,
      replacement: entry.placeholder,
      confidence: s.confidence,
      source: "server",
      key: entry.key,
    });
  }

  if (input.policy.birthDateToYear) {
    for (const b of findBirthDates(source)) {
      addIfFree(spans, {
        start: b.start,
        end: b.end,
        type: "BIRTH_DATE",
        placeholder: null,
        surface: source.slice(b.start, b.end),
        replacement: b.year,
        confidence: 1,
        source: "policy",
        key: ledgerKey("BIRTH_DATE", source.slice(b.start, b.end)),
      });
    }
  }

  const released = input.released ?? new Set<string>();
  const known = input.ledger
    .entries()
    .filter((e) => !released.has(e.key))
    .flatMap((e) => e.variants.map((v) => ({ entry: e, value: v })))
    .filter((x) => x.value.trim().length >= MIN_SWEEP_LENGTH)
    .sort((a, b) => b.value.length - a.value.length);
  for (const { entry, value } of known) {
    for (const [start, end] of sweepSpans(source, value)) {
      addIfFree(spans, {
        start,
        end,
        type: entry.type,
        placeholder: entry.placeholder,
        surface: source.slice(start, end),
        replacement: entry.placeholder,
        confidence: 1,
        source: "sweep",
        key: entry.key,
      });
    }
  }

  spans.sort((a, b) => a.start - b.start);
  const kept = spans.filter((s) => !released.has(s.key));

  // `checked` is the outgoing text with released values masked: a value the
  // user released may contain a shorter known value, which must not count as
  // a survivor there.
  let text = "";
  let checked = "";
  let at = 0;
  for (const s of spans) {
    const gap = source.slice(at, s.start);
    const isReleased = released.has(s.key);
    text += gap + (isReleased ? s.surface : s.replacement);
    checked += gap + (isReleased ? " \u2063 " : s.replacement);
    at = s.end;
  }
  text += source.slice(at);
  checked += source.slice(at);

  const mustNotSurvive = [...(input.alwaysRedact ?? []), ...known.map((k) => k.value)];
  const survivor = verifyRedactions(checked, mustNotSurvive);
  if (survivor) throw new SurvivorError(survivor);

  const countsByType: Record<string, number> = {};
  for (const s of kept) countsByType[s.type] = (countsByType[s.type] ?? 0) + 1;

  return {
    text,
    source,
    spans: kept,
    fallbackMode,
    namesComplete,
    countsByType,
    amountsKept: input.policy.disabledTypes.includes("FINANCIAL_AMOUNT") ? countAmounts(text) : 0,
  };
}
