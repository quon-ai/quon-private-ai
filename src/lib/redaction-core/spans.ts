/**
 * Client-side mirror of the backend's redaction span matcher, plus the check that
 * turns "we asked for this to be redacted" into a provable fact.
 *
 * Why a mirror exists at all: a hand-redaction is enforced by sending the value
 * in `always_redact`, and the BACKEND decides where it matches
 * (`scrubber.find_spans`). If the client's idea of "this value occurs here"
 * disagrees with the backend's, the product either promises a redaction that
 * never happens (fail-open - the whole point of the feature lost) or blocks a
 * send that would have been fine. So the two implementations are pinned together
 * by a shared fixture generated FROM the backend:
 * `tests/fixtures/find-spans-cases.json`, asserted by
 * `src/lib/redactSpans.test.ts` and `tests/test_find_spans_parity.py`.
 *
 * Two divergences that would otherwise be silent, both handled below:
 *
 *  - **`\w` is not the same in both languages.** Python's `\w` under `re.UNICODE`
 *    matches `ä ö ü ß é`; JavaScript's `\w` is ASCII-only. Using `\w` here would
 *    make the client believe `Öl` occurs inside `Größe` when the backend says it
 *    does not - i.e. the client would declare a value redactable that the backend
 *    then leaves in place. `[\p{L}\p{N}_]` with the `u` flag is the mirror of
 *    Python's semantics (which also drive `str.isalnum()`).
 *
 *  - **Lookbehind is avoided on purpose.** The backend uses `(?<!\w)`; the
 *    boundary is checked here by index inspection instead. Lookbehind works in
 *    current WebKit, but this is the one gate whose behaviour must not depend on
 *    a Safari version - a regex that fails to compile would throw inside the
 *    verifier and turn every send into a failure.
 *
 * Also deliberate: matching uses a case-insensitive RegExp rather than
 * `toLowerCase()` on both sides. Lowercasing can CHANGE STRING LENGTH for some
 * characters (`"İ".toLowerCase().length === 2`), which would silently shift every
 * offset after it.
 */

/** Mirrors Python's Unicode `\w` / `str.isalnum() or "_"`. */
const WORDISH = /[\p{L}\p{N}_]/u;
/** Mirrors Python's `\d`: a decimal digit. */
const DIGIT = /^\p{Nd}/u;
/** Mirrors `scrubber._ENDS_IN_TLD_RE`: an e-mail value that ends in a TLD.
 *  `[\p{L}\p{Nl}\p{No}]` is `WORDISH` without digits and "_", Python's `[^\W\d_]`. */
const ENDS_IN_TLD = /@[^@\n]*\.[^\S\n]*[\p{L}\p{Nl}\p{No}]{2,}$/u;
/** Mirrors `scrubber._ADDRESS_DOMAIN_RE`, anchored at both ends like its `fullmatch`.
 *  A scanner may put blanks around the "@" and the dots; the TLD is group 1. */
const ADDRESS_DOMAIN =
  /^@[^\S\n]*[\p{L}\p{N}_-]+(?:[^\S\n]*\.[^\S\n]*[\p{L}\p{N}_-]+)*[^\S\n]*\.[^\S\n]*([\p{L}\p{Nl}\p{No}]{2,})$/u;
/** Mirrors `scrubber._SPACED_TLD_RE`: with blanks in the domain, the TLD is lowercase. */
const SPACED_TLD = /^[a-z]{2,24}$/;
/** Mirrors `scrubber._EMAIL_LOOKBACK`. */
const EMAIL_LOOKBACK = 254;
/** The letters of a case change, as `scrubber._TLD_END` and
 *  `scrubber._AT_A_CASE_CHANGE` read them, whatever the value's case: the
 *  TLD's last letter is ASCII, the word glued to it may start with an umlaut. */
const TLD_LOWER = /^[a-z]$/;
const TLD_UPPER = /^[A-Z]$/;
const CAPITAL = /^[A-ZÄÖÜ]$/;
const SMALL = /^[a-zäöüß]$/;

/** Mirrors the case changes of `scrubber._TLD_END`: between `text[at - 1]`, the
 *  last letter of a TLD, and `text[at]`, the start of a word glued to it. */
function caseChangeAt(text: string, at: number): boolean {
  const last = text[at - 1] ?? "";
  const next = text[at] ?? "";
  if (!CAPITAL.test(next)) return false;
  return TLD_LOWER.test(last) || (TLD_UPPER.test(last) && SMALL.test(text[at + 1] ?? ""));
}

/** Mirrors `scrubber._address_ends_at`: an e-mail address ends with its TLD
 *  right in front of `at`. A domain holds no "@", so the last one in front of
 *  `at` is the only one that can open it. Only the longest address's length
 *  is searched, so the cost per occurrence does not grow with the text. */
function addressEndsAt(text: string, at: number): boolean {
  const from = Math.max(0, at - EMAIL_LOOKBACK);
  const sign = text.slice(from, at).lastIndexOf("@");
  if (sign < 0) return false;
  const domain = text.slice(from + sign, at);
  const m = ADDRESS_DOMAIN.exec(domain);
  if (m === null) return false;
  return !/\s/.test(domain) || SPACED_TLD.test(m[1]);
}

/** Escapes only what is safe to escape under the `u` flag - `\-` and friends are
 *  invalid identity escapes in Unicode mode and would throw. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Mirrors `scrubber._normalize_value`: trim, then strip one layer of wrapping
 *  quotes (the model sometimes adds them), then trim again. */
export function normalizeRedactValue(value: string): string {
  let v = value.trim();
  if (v.length >= 2 && `"'\``.includes(v[0]) && v[v.length - 1] === v[0]) {
    v = v.slice(1, -1).trim();
  }
  return v;
}

/**
 * Every case-insensitive occurrence of `value` in `text`, as `[start, end)`.
 *
 * A word boundary is required only where the value itself begins or ends with a
 * word character - so `+49 30 1234`, IBANs and emails still match mid-sentence,
 * while `Marco` does not match inside `marco_abenteuer`.
 *
 * One exception, as in the backend: an e-mail address ends at its TLD. An
 * address may be followed directly by a digit, by a capital after a lowercase
 * letter, or by a capitalised word after a capital, and a value may stand
 * directly behind an address where it starts the same way
 * ("max@example.org01701234567", "info@talbach.deTelefon").
 *
 * A rejected occurrence moves the search on by one code point, not past its
 * end. The backend's lookarounds do the same, and an occurrence that starts
 * inside a rejected one may be valid: "a-a" in "xa-a-a" is (3, 6). One code
 * unit is not enough: inside a surrogate pair, `exec` under the `u` flag steps
 * back to the pair's start and finds the same occurrence forever.
 */
export function findSpansJs(text: string, value: string): Array<[number, number]> {
  const v = normalizeRedactValue(value);
  if (!v) return [];

  const needBoundaryBefore = WORDISH.test(v[0]);
  const needBoundaryAfter = WORDISH.test(v[v.length - 1]);
  const startsWithADigit = DIGIT.test(v);
  const endsInATld = ENDS_IN_TLD.test(v);

  let re: RegExp;
  try {
    re = new RegExp(escapeRegExp(v), "giu");
  } catch {
    return []; // mirrors the backend's `except re.error: return []`
  }

  const spans: Array<[number, number]> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    const before = start > 0 ? text[start - 1] : "";
    const after = end < text.length ? text[end] : "";
    // The closing side first: it costs nothing, and the opening side may look back.
    const ok =
      (!needBoundaryAfter ||
        !after ||
        !WORDISH.test(after) ||
        (endsInATld && (DIGIT.test(after) || caseChangeAt(text, end)))) &&
      (!needBoundaryBefore ||
        !before ||
        !WORDISH.test(before) ||
        ((startsWithADigit || caseChangeAt(text, start)) && addressEndsAt(text, start)));
    if (ok) {
      spans.push([start, end]);
    } else {
      re.lastIndex = start + ((text.codePointAt(start) ?? 0) > 0xffff ? 2 : 1);
    }
  }
  return spans;
}

/** True when the value would match somewhere in the text - i.e. asking for it to
 *  be redacted will actually do something. Used to refuse a hand-redaction that
 *  would draw a mark and redact nothing. */
export function occursIn(text: string, value: string): boolean {
  return findSpansJs(text, value).length > 0;
}

/**
 * The fail-closed check. Returns the first term that is still present in the
 * scrubbed text, or null when every term was honoured.
 *
 * This is what makes a hand-redaction a guarantee rather than a hope: the client
 * asked for these values to be removed, so if one survived, the send must not
 * proceed. Callers throw on a non-null result; every existing scrub call site
 * already fails closed on a throw.
 */
export function verifyRedactions(scrubbed: string, terms: readonly string[]): string | null {
  for (const term of terms) {
    if (!normalizeRedactValue(term)) continue;
    if (findSpansJs(scrubbed, term).length > 0) return term;
  }
  return null;
}

/* Note on placeholders, because it looks like a missing guard: a placeholder is
 * the PROOF a value was redacted, but it is also text - so could a term like "1"
 * or "Person" match inside "[PERSON_1]" and fail a send that was correct?
 *
 * No, and the word-boundary rule is why. "Person" inside "[PERSON_1]" is followed
 * by "_", which is a word character, so the trailing-boundary requirement rejects
 * it; "1" is preceded by "_" and rejected the same way. A term that spans a whole
 * placeholder ("[PERSON_1]") cannot arise either - `manualRedact` refuses any
 * value containing "[" or "]".
 *
 * This was originally "fixed" by stripping placeholders before checking, with a
 * test to match. Deliberately breaking that stripping showed the test still
 * passed: the guard was never doing anything, because the boundary rule already
 * held. Removed rather than kept as decoration - an unexercised branch in the
 * gate that decides whether a send is allowed is worse than no branch. The
 * property is asserted directly in redactSpans.test.ts instead.
 */
