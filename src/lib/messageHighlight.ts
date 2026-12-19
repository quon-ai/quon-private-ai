/**
 * Marks for a sent message: the detected values in its original text, or the
 * placeholders in the anonymized one.
 */
import { hitsFromEntities, segmentText } from "@/lib/documents/detectionPreview";
import type { Entity } from "@/lib/quonApi";

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export type HighlightSegment = string | { match: string; type: string };

/**
 * Split `text` into plain strings and highlighted PII segments. In the original
 * view every spelling of every detected value is matched the way the backend
 * placed it (case-insensitive, word boundaries), so the marks show what was
 * redacted; in the anonymized view the placeholders are. Longer needles are
 * tried first so a full name wins over its first name.
 */
export function highlightSegments(
  text: string,
  entities: Entity[],
  showOriginal: boolean,
): HighlightSegment[] {
  if (showOriginal) {
    return segmentText(text, hitsFromEntities(entities)).map((seg) =>
      seg.type === null ? seg.text : { match: seg.text, type: seg.type },
    );
  }
  const seen = new Set<string>();
  const needles: { needle: string; type: string }[] = [];
  for (const e of entities) {
    const needle = e.placeholder;
    if (!needle || seen.has(needle)) continue;
    seen.add(needle);
    needles.push({ needle, type: e.type });
  }
  if (needles.length === 0) return [text];
  needles.sort((a, b) => b.needle.length - a.needle.length);
  const typeByNeedle = new Map(needles.map((n) => [n.needle, n.type]));
  const re = new RegExp(`(${needles.map((n) => escapeRegExp(n.needle)).join("|")})`, "g");

  const out: HighlightSegment[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push({ match: m[0], type: typeByNeedle.get(m[0]) ?? "" });
    last = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
