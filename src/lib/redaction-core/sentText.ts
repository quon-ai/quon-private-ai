/** One reviewable hit in the outgoing text. */
export interface ReviewItem {
  placeholder: string;
  value: string;
  /** The other spellings redacted under the same placeholder (see Entity). */
  spellings?: string[];
  /** The original text of each occurrence of the placeholder, in order: an
   *  un-redacted item sends the user's own spelling at each place. Without it
   *  every place gets `value`. */
  occurrences?: string[];
  type: string;
  confidence?: number;
  /** true = keep redacted (placeholder); false = send the real value */
  active: boolean;
  /** true = added manually by the user (select-to-redact) */
  isManual?: boolean;
}

/**
 * The exact text that will be sent: detected placeholders are kept unless the
 * user un-redacted them, which puts back what each place said; manual
 * selections are replaced by their placeholder.
 */
export function buildSentText(base: string, items: ReviewItem[]): string {
  let text = base;
  for (const it of items) {
    if (it.isManual) {
      if (it.active) text = text.split(it.value).join(it.placeholder);
    } else if (!it.active) {
      text = text
        .split(it.placeholder)
        .reduce((out, part, i) => out + (it.occurrences?.[i - 1] ?? it.value) + part);
    }
  }
  return text;
}
