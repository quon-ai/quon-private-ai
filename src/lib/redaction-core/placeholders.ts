/**
 * Indexed placeholders (`[PERSON_1]`): matching, parsing and re-hydration.
 *
 * Labels are what the scrubber writes into the placeholder, not entity types:
 * FINANCIAL_AMOUNT is written as AMOUNT, INSURANCE_ID as INSID
 * (scrubber.INDEXED_LABELS). Code that needs the type keeps it next to the
 * placeholder; nothing here maps one to the other.
 */

/** Canonical indexed placeholders like [PERSON_1], [EMAIL_2], [AMOUNT_3]. */
export const PLACEHOLDER_RE = /\[[A-Z]+_\d+\]/g;

/**
 * Tolerant matcher used only for re-hydration. A model echoing a placeholder back
 * sometimes lightly mutates it - case drift (`[Person_1]`), separator drift
 * (`[PERSON-1]`, `[PERSON 1]`) or inner padding (`[ PERSON_1 ]`). We still want to
 * restore those. (Markdown-bold `**[PERSON_1]**` already matches - the `**` sit
 * outside the brackets.)
 *
 * The SECOND alternative matches a BRACKET-LESS uppercase token (`PERSON_1`): the
 * model regularly drops the brackets when forming a possessive/genitive
 * (`PERSON_1s Bedürfnisse`) or otherwise inlining the token - a real reported bug
 * where the answer showed a raw `PERSON_1` instead of the name. This is safe
 * because a bare match with no matching map entry is a no-op (returns the token
 * unchanged), so ordinary uppercase_number tokens in text are never altered.
 * Each match is normalized back to the canonical `[TYPE_N]` key before lookup.
 */
export const PLACEHOLDER_RE_TOLERANT = /\[\s*([A-Za-z]+)[\s_-]+(\d+)\s*\]|\b([A-Z]{2,})_(\d+)/g;

/** `[PERSON_1]` from a label and an index. */
export function placeholderFor(label: string, index: number): string {
  return `[${label}_${index}]`;
}

/** Label and index of a canonical placeholder, or null. */
export function parsePlaceholder(token: string): { label: string; index: number } | null {
  const m = /^\[([A-Z]+)_(\d+)\]$/.exec(token);
  return m ? { label: m[1], index: Number(m[2]) } : null;
}

/**
 * Replace every indexed placeholder using `map` in a single pass (no cascade).
 * Tolerant of light model mutations of the token; a token with no matching map
 * entry is left exactly as-is (never turned into a half-rendered placeholder).
 */
export function applyPlaceholders(text: string, map: Record<string, string>): string {
  return text.replace(
    PLACEHOLDER_RE_TOLERANT,
    (token, bType: string, bIdx: string, uType: string, uIdx: string) => {
      const type = bType ?? uType;
      const index = bIdx ?? uIdx;
      const canonical = `[${type.toUpperCase()}_${index}]`;
      return map[canonical] ?? map[token] ?? token;
    },
  );
}

export interface PlaceholderHit {
  start: number;
  end: number;
  /** The canonical form, `[PERSON_1]`, whatever the model wrote. */
  canonical: string;
}

/** Every tolerant placeholder occurrence in `text`, with its canonical form. */
export function findPlaceholders(text: string): PlaceholderHit[] {
  const hits: PlaceholderHit[] = [];
  for (const m of text.matchAll(PLACEHOLDER_RE_TOLERANT)) {
    const type = m[1] ?? m[3];
    const index = m[2] ?? m[4];
    const start = m.index ?? 0;
    hits.push({
      start,
      end: start + m[0].length,
      canonical: `[${type.toUpperCase()}_${index}]`,
    });
  }
  return hits;
}

/**
 * Neutralise placeholder-shaped text that is already in the user's input, so it
 * cannot be confused with a placeholder we issue: `[PERSON_2]` becomes
 * `(PERSON 2)` and `PERSON_2` becomes `PERSON 2`. Neither form matches
 * PLACEHOLDER_RE_TOLERANT, so a literal in a document is never "restored" to a
 * real value in the answer.
 */
export function escapePlaceholderLiterals(text: string): string {
  return text
    .replace(/\[\s*([A-Za-z]+)[\s_-]+(\d+)\s*\]/g, "($1 $2)")
    .replace(/\b([A-Z]{2,})_(\d+)/g, "$1 $2");
}
