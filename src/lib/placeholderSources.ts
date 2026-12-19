/**
 * What each placeholder in a scrubbed text replaced in the original.
 *
 * One placeholder stands for every spelling of an entity ("0171 2468013" and
 * "01712468013"), and the entity report names one value. Putting a placeholder
 * back from that value would change the user's spelling at the other places;
 * this lines the scrubbed text up with the original to find each place's own
 * text instead.
 */
import { entitySpellings, type Entity } from "@/lib/quonApi";

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type Token = { literal: string } | { placeholder: string };

/**
 * Per placeholder, the original text of each occurrence, in order. Null when
 * the two texts do not line up: then the caller falls back to the value.
 *
 * The backend reads the text NFC-normalised, so the original is too before the
 * comparison. Every text between two placeholders must stand in the original
 * as it is; at a placeholder one of the entity's spellings must follow, in any
 * case, with the next text right behind it.
 */
export function placeholderSources(
  original: string,
  scrubbed: string,
  entities: Array<Pick<Entity, "placeholder" | "value" | "spellings">>,
): Map<string, string[]> | null {
  const spellings = new Map<string, string[]>();
  for (const e of entities) {
    if (!e.placeholder || spellings.has(e.placeholder)) continue;
    spellings.set(
      e.placeholder,
      entitySpellings(e).sort((a, b) => b.length - a.length),
    );
  }
  const out = new Map<string, string[]>();
  if (spellings.size === 0) return out;

  const re = new RegExp([...spellings.keys()].map(escapeRegExp).join("|"), "g");
  const tokens: Token[] = [];
  let last = 0;
  for (const m of scrubbed.matchAll(re)) {
    const at = m.index ?? 0;
    tokens.push({ literal: scrubbed.slice(last, at) }, { placeholder: m[0] });
    last = at + m[0].length;
  }
  tokens.push({ literal: scrubbed.slice(last) });

  const src = original.normalize("NFC");
  let i = 0;
  for (let t = 0; t < tokens.length; t++) {
    const token = tokens[t];
    if ("literal" in token) {
      if (!src.startsWith(token.literal, i)) return null;
      i += token.literal.length;
      continue;
    }
    // Tokens alternate, so a literal (perhaps empty) always follows.
    const next = (tokens[t + 1] as { literal: string }).literal;
    const fits = (spelling: string) =>
      src.slice(i, i + spelling.length).toLowerCase() === spelling.toLowerCase() &&
      src.startsWith(next, i + spelling.length);
    const spelling = spellings.get(token.placeholder)?.find(fits);
    if (spelling === undefined) return null;
    const list = out.get(token.placeholder) ?? [];
    list.push(src.slice(i, i + spelling.length));
    out.set(token.placeholder, list);
    i += spelling.length;
  }
  return i === src.length ? out : null;
}

export interface PlacedItem {
  placeholder: string;
  value: string;
  spellings?: string[];
  isManual?: boolean;
  occurrences?: string[];
}

/** The items of one scrubbed text, each told what its placeholder replaced at
 *  every place in `original`. Manual items are not in the scrubbed text and
 *  stay as they are, and so does every item when the texts do not line up. */
export function withOccurrences<T extends PlacedItem>(
  items: T[],
  original: string,
  scrubbed: string,
): T[] {
  const sources = placeholderSources(
    original,
    scrubbed,
    items.filter((it) => !it.isManual),
  );
  if (!sources) return items;
  return items.map((it) => {
    const occurrences = it.isManual ? undefined : sources.get(it.placeholder);
    return occurrences ? { ...it, occurrences } : it;
  });
}
