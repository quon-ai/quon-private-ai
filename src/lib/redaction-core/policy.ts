/**
 * What a user keeps in clear for an analysis, and the one transformation that
 * is neither "redact" nor "keep": a birth date reduced to its year.
 *
 * The year matters for a pension analysis (age, retirement date) and is far
 * less identifying than the full date. The server has no birth-date type yet,
 * so a birth date is found here by its label ("geb.", "Geburtsdatum",
 * "date of birth", ...). With DATE disabled on the server the full date would
 * otherwise go out as it is.
 */

export type ProfileId = "finance" | "general" | "strict";

export interface Policy {
  /** Sent to /scrub as `disabled_types`. */
  disabledTypes: string[];
  /** Replace a labelled birth date by its year. */
  birthDateToYear: boolean;
}

export const PROFILES: Record<ProfileId, Policy> = {
  // Amounts, percentages, contribution periods and the birth year stay usable.
  finance: { disabledTypes: ["FINANCIAL_AMOUNT", "DATE"], birthDateToYear: true },
  // The app's default: amounts kept, every date redacted.
  general: { disabledTypes: ["FINANCIAL_AMOUNT"], birthDateToYear: false },
  strict: { disabledTypes: [], birthDateToYear: false },
};

const MONTHS =
  "Januar|Jänner|Februar|März|Maerz|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember|" +
  "January|February|March|May|June|July|October|December|" +
  "Jan|Feb|Mär|Mrz|Apr|Jun|Jul|Aug|Sep|Sept|Okt|Oct|Nov|Dez|Dec";

const LABEL =
  "geb\\.|geboren(?:\\s+am)?|Geburtsdatum|Geb\\.-Datum|Geburtstag|Geburtsdat\\.|" +
  "date\\s+of\\s+birth|birth\\s*date|born(?:\\s+on)?|DOB";

const DATE =
  "(\\d{1,2})\\.\\s?(\\d{1,2})\\.\\s?(\\d{4}|\\d{2})\\b" +
  "|(\\d{4})-(\\d{2})-(\\d{2})\\b" +
  "|(\\d{1,2})/(\\d{1,2})/(\\d{4}|\\d{2})\\b" +
  `|(\\d{1,2})\\.?\\s+(?:${MONTHS})\\.?\\s+(\\d{4})\\b` +
  `|(?:${MONTHS})\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`;

// The date may follow its label by up to 40 characters on the same line, which
// covers "Geburtsdatum der versicherten Person: 01.02.1960" and table cells.
const BIRTH_RE = new RegExp(`(?:${LABEL})[^\\n\\d]{0,40}?(?:${DATE})`, "giu");
const DATE_RE = new RegExp(DATE, "iu");

export interface BirthDateHit {
  start: number;
  end: number;
  year: string;
}

function fullYear(y: string, now = new Date()): string {
  if (y.length === 4) return y;
  const yy = Number(y);
  const cur = now.getFullYear() % 100;
  return String(yy > cur ? 1900 + yy : 2000 + yy);
}

/** Labelled birth dates; the span covers the date only, not its label. */
export function findBirthDates(text: string): BirthDateHit[] {
  const hits: BirthDateHit[] = [];
  for (const m of text.matchAll(BIRTH_RE)) {
    const whole = m[0];
    const d = DATE_RE.exec(whole);
    if (!d) continue;
    const start = (m.index ?? 0) + (d.index ?? 0);
    const g = d.slice(1);
    const year = g[2] ?? g[3] ?? g[8] ?? g[10] ?? g[12];
    if (!year) continue;
    hits.push({ start, end: start + d[0].length, year: fullYear(year) });
  }
  return hits;
}

const AMOUNT_RE =
  /(?:€|EUR|USD|\$|CHF|£)\s?-?\d[\d.,']*|-?\d[\d.,']*\s?(?:€|EUR|Euro|USD|\$|CHF|£)/giu;

/** How many currency amounts a text holds; the card says how many stay visible. */
export function countAmounts(text: string): number {
  return [...text.matchAll(AMOUNT_RE)].length;
}
