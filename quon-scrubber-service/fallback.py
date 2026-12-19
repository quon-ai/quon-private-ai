"""Deterministic safety-net / fallback detection.

Runs alongside the NER layer on every request (the safety net) and carries the
whole request on its own when that layer is unavailable (``fallback_mode``).
Covers the high-confidence, regex-friendly PII types:
  - EMAIL / PHONE / IBAN via Presidio's pattern recognizers
  - FINANCIAL_AMOUNT via a local currency regex (toggle: SAFETY_NET_AMOUNTS)

The Presidio recognizers are invoked *directly* - no ``AnalyzerEngine`` and no
spaCy NLP engine is ever constructed, so no NER model is loaded. ``presidio-
analyzer`` pulls spaCy in transitively, but this module never imports or runs it.
"""

from __future__ import annotations

import logging
import re
from bisect import bisect_right
from collections.abc import Iterator

from config import settings

logger = logging.getLogger("quon.fallback")

FALLBACK_LOG_MESSAGE = (
    "QUON fallback mode active – deterministic patterns only (EMAIL/PHONE/IBAN/BETRAG)"
)

# Map Presidio entity labels -> QUON entity types.
_PRESIDIO_TO_QUON = {
    "EMAIL_ADDRESS": "EMAIL",
    "PHONE_NUMBER": "PHONE",
    "IBAN_CODE": "IBAN",
}

# --- Long runs ------------------------------------------------------------
# A pattern that can start anywhere in a run of its own characters ("a.a.a."
# for a host, digits for an amount) reads the run to its end from every start,
# and a run of n characters costs n * n steps. One request of the maximum
# length then holds the process for a minute.
#
# The patterns below that have this shape carry a second alternative, tried
# when the entity does not match: it consumes the part of the run in which no
# later start can match either, so the scan goes on behind it. Which part
# that is follows from the pattern and is argued at each one. The alternative
# only applies to a run of at least this many characters. Shorter runs take
# the path they always took, and their cost is bounded by this length.
_LONG_RUN = 64


def _skipping(name: str, entity: str, skip: str, flags: int = 0, long_run: int = _LONG_RUN) -> re.Pattern:
    """`entity` as the group `name`, or else `skip` over a run of `long_run` and more.

    `<n>` in `skip` stands for the run length. A match without the group is a
    skipped run, not a detection.
    """
    return re.compile(rf"(?P<{name}>{entity})|{skip.replace('<n>', str(long_run))}", flags)

# --- Currency-amount detection -------------------------------------------
# A number adjacent to a currency symbol/word (either order), with an optional
# magnitude word. Deterministic, so amounts are never missed by the small model
# - at the cost of also redacting public figures (e.g. a company's revenue).
_CURRENCY = (
    r"€|\$|£|¥|\bEUR\b|\bUSD\b|\bGBP\b|\bCHF\b|\bEuro\b|\bDollars?\b|\bPfund\b|\bFranken\b"
)
# Grouped form requires a thousands separator ((?:[.,]\d{3})+), so a plain number
# like "8045" falls to the second alternative and matches in full - otherwise
# \d{1,3} grabbed only "804", the span missed the word boundary, and the amount
# wasn't redacted at all (a leak). The order also matters: try the grouped form first.
_NUMBER = r"\d{1,3}(?:[.,]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?"
_MAGNITUDE = (
    r"(?:\s?(?:Milliarde(?:n)?|Million(?:en)?|billion|million|thousand|"
    r"Mrd\.?|Mia\.?|Mio\.?|Mill\.?|Tsd\.?|Tausend|[kKmMbB]\b))?"
)
_AMOUNT = (
    rf"(?:{_CURRENCY})\s?(?:{_NUMBER}){_MAGNITUDE}"  # $320,000 / €20 million
    rf"|(?:{_NUMBER}){_MAGNITUDE}\s?(?:{_CURRENCY})"  # 145.000 € / 2,3 Mio. €
)
# The skip (see "Long runs"). A number in front of a currency has to end where
# its digits end, so in a digit run only the first start and the last three
# can match: after a failed start the run is skipped up to its last three
# digits. If those fail too, no currency follows the groups of three behind
# them, and each of those groups would fail for the same reason.
_AMOUNT_SKIP = r"(?=[\d.,]{<n>})(?:\d+(?=\d{3}(?!\d))|\d{1,3}(?:[.,]\d{3}(?!\d))*)"
_AMOUNT_RE = _skipping("amount", _AMOUNT, _AMOUNT_SKIP, re.IGNORECASE)

# --- Phone supplement (recall-first) -------------------------------------
# Presidio's PhoneRecognizer VALIDATES numbers (real NANP area codes etc.), so a
# clearly phone-shaped string with an unassigned area code slips through. A privacy
# tool should redact anything phone-shaped. This tight North-American-style pattern
# (optional +cc, optional parens, 3-3-4 grouped with separators) catches those while
# staying FP-safe: it needs the grouped structure, so IPs/versions/IDs don't match.
_PHONE_SUPPLEMENT_RE = re.compile(
    r"(?<![\w])(?:\+\d{1,3}[ ]?)?\(?\d{3}\)?[ .\-/]\d{3}[ .\-/]\d{4}(?![\w])"
)
# An area code in parentheses, as letterheads and forms print it: "(030) 1234567",
# and from a scanner "( 711 )123456". Presidio drops a number whose area code it
# does not know. A number in parentheses is also a table row or a negative
# amount ("Position (10) 1250000", "(2345) 1890"), so the area code needs its
# leading zero or the spaces a scanner puts inside the parentheses; a year
# there ("( 2019 ) 1234") is a citation.
_PAREN_AREA_PHONE_RE = re.compile(
    r"(?<![\w(])\((?:[^\S\n](?!(?:19|20)\d\d[^\S\n]\))\d{2,5}[^\S\n]|0\d{1,4})\)"
    r"[^\S\n]?\d{3,8}(?:[ \-/]\d{2,8}){0,3}(?![\w]|[.,]\d)"
)
#: Digits a phone number has at least, area code included.
_PHONE_MIN_DIGITS = 7

# A dotted German/European DATE is not a phone number. Presidio's
# PhoneRecognizer happily validates "30.05.2028" as a phone (found via the
# real-world prompt eval - two of its three PHONE detections were dates), so
# every PHONE candidate is checked against this shape before being emitted.
# Deliberately narrow: exactly day.month.year with nothing else in the value - 
# a real phone number never consists of exactly two dots separating 1-2/1-2/2-4
# digit groups, so this cannot suppress a genuine phone. Shared with ner.py
# (its Presidio engine has the same failure mode).
# The dotted German date, unanchored so it can also be detected and not merely
# excluded from PHONE. Keeping "30.05.2028" out of PHONE is not the same as
# emitting it as a DATE: measured over 45 real German documents (insurance,
# invoices, medical, utilities), dd.mm.yyyy was the single most common identifier
# shape at 126 occurrences, and a net that only excluded it detected none of them.
#
# Both groups are capped at two digits and the year at 2 or 4, which is what keeps
# version strings ("1.2.3"), section numbers ("§ 5.2.1") and grouped amounts
# ("1.234.567") out: each fails on a group that is too long or a 1-digit year.
_DOTTED_DATE = r"\b\d{1,2}\.\d{1,2}\.(?:\d{4}|\d{2})\b"
_DOTTED_DATE_RE = re.compile(_DOTTED_DATE)
_DATE_NOT_PHONE_RE = re.compile(rf"^\s*{_DOTTED_DATE}\s*$".replace(r"\b", ""))


def looks_like_date(value: str) -> bool:
    """True if ``value`` is exactly a dotted date ("30.05.2028") - see above."""
    return bool(_DATE_NOT_PHONE_RE.match(value))


# --- Titled-name supplement (recall-first) -------------------------------
# The German spaCy model (de_core_news_md) routinely fails to tag a bare
# title+surname span as a PERSON at all ("Herr Sandberg", "Frau Steinweg" -> []),
# so those names leak whenever the LLM enrichment layer is also unavailable
# (outage / budget / rate-limit) - a confirmed production gap. An honorific is
# strong, deterministic evidence that the following capitalized token is a
# person's name, so we redact it here: always-on, model-independent, same tier as
# the phone/amount supplements (no cloud dependency). Only the NAME is captured
# (the honorific stays visible - it isn't PII), mirroring how NER trims
# "CEO Kapferer" -> "Kapferer". Requiring a Capitalized name keeps precision
# reasonable; genuinely lowercase names remain the LLM's job (casing is NER's own
# main signal). One or two name tokens cover "Frau Müller" and "Frau Anna Müller".
_TITLED_NAME = r"[A-ZÄÖÜ][a-zäöüß]+(?:[-'][A-ZÄÖÜ][a-zäöüß]+)?"
# Full-word honorifics take no trailing period (keeping it out avoids matching a
# sentence-final "... den Herr. Dann ..."); abbreviations may carry one. Repeatable so
# "Prof. Dr. Müller" resolves to the trailing name.
_TITLE = r"(?:Herr|Frau|Mister|Madam|(?:Dr|Prof|Mr|Mrs|Ms|Mx)\.?)"

#: Public alias - other detectors need the same title vocabulary rather than a
#: second, drifting copy. GLiNER spans "Herr Sandberg" as one PERSON and has to
#: trim the honorific back off: the title is not PII and removing it makes the
#: redacted sentence unreadable ("[PERSON] wohnt..." instead of "Herr [PERSON] wohnt...").
TITLE_PATTERN = _TITLE
# German academic qualifiers sit between the title and the name ("Dr. med. Stefan
# Weber", "Prof. Dr. rer. nat. Ada Lovelace"). They are lowercase, so the name
# pattern cannot match them, and without this step the whole span is skipped - a
# real miss on the golden set wherever an honorific is followed by a qualifier.
# The qualifier is consumed, never emitted: the
# honorific deliberately stays in the output (it is not PII, and
# test_titled_name_redacted_end_to_end_without_llm asserts it) - only the NAME is
# redacted.
_TITLE_QUALIFIER = r"(?:med|rer|nat|phil|jur|oec|h\.c|habil|Ing|LL\.M|MBA)\.?"
#: Public alias, for the same reason as TITLE_PATTERN.
TITLE_QUALIFIER_PATTERN = _TITLE_QUALIFIER
_TITLED_NAME_RE = re.compile(
    rf"\b(?:{_TITLE}\s+)+(?:{_TITLE_QUALIFIER}\s+)*"
    rf"(?P<name>{_TITLED_NAME}(?:\s+{_TITLED_NAME})?)"
)

# --- Address supplement (deterministic, recall-first) --------------------
# Positive ADDRESS detection, model-independent (so an address is redacted even
# with the LLM offline). Two shapes cover the common German cases:
#   1. street name + house number: a Capitalized single-word street ending in a
#      street suffix (broad set - over-redacting an address is acceptable, unlike
#      PERSON suppression which needs the surname-safe narrow STREET_SUFFIXES),
#      then a 1-4 digit house number with an optional letter ("Bahnhofstraße 12",
#      "Rehbergplatz 5a", "Rosenweg 3"). Multi-word streets ("Unter den Linden 7")
#      are deliberately left to the LLM - an optional leading word here would
#      wrongly swallow the preceding word ("Wohnhaft Rehbergplatz 5a").
#   2. postal code + city: a German 5-digit PLZ followed by a Capitalized city
#      ("12345 Berlin", "80331 München").
# House number / PLZ are required so a bare street word or city never matches.
# --- Spelled-out dates ------------------------------------------------------
# The dotted form (30.05.2028) is deterministic above; the written form belongs
# in the net too rather than with a model. On the golden set 5 of a 7B model's 11
# leaks were exactly this shape, in both languages ("15. April", "12. März",
# "March 14th", "June 5th", each with or without a year), while a 24B caught
# them. A privacy guarantee that depends on whether a model felt like emitting a
# date is not a guarantee - here it holds for every model and with no model at
# all.
#
# Case-sensitive on purpose: lowercase "may"/"march" are ordinary English words,
# and every pattern requires an adjacent day number, so prose does not match.
def month_words() -> tuple[str, ...]:
    """The month vocabulary the net already carries, lowercased.

    Exposed so callers do not re-declare it. Months and weekdays are a closed
    class per language - unlike a gazetteer of names or role nouns, this list
    cannot grow.
    """
    return tuple(
        w.lower()
        for group in (_DE_MONTHS, _EN_MONTHS)
        for w in group.split("|")
    )


_DE_MONTHS = (
    "Januar|Februar|März|Maerz|April|Mai|Juni|Juli|August|September|Oktober|"
    "November|Dezember"
)
_EN_MONTHS = (
    "January|February|March|April|May|June|July|August|September|October|"
    "November|December"
)
_SPELLED_DATE_RE = re.compile(
    rf"\b\d{{1,2}}\.\s*(?:{_DE_MONTHS})(?:\s+\d{{4}})?"
    rf"|\b(?:{_EN_MONTHS})\s+\d{{1,2}}(?:st|nd|rd|th)?(?:,?\s+\d{{4}})?"
    rf"|\b\d{{1,2}}(?:st|nd|rd|th)?\s+(?:{_EN_MONTHS})(?:,?\s+\d{{4}})?",
    re.UNICODE,
)

# --- Insurance / health-insurance identifiers -------------------------------
# Prefixed German forms (VN-2024-88421, KV-98234-A-7); small models leak
# them, so they are deterministic.
_INSURANCE_ID_RE = re.compile(r"\b(?:VN|VNR|KV|KVNR|VS)-[A-Z0-9]{2,}(?:-[A-Z0-9]+)*\b")

# The bare KVNR shape ([A-Z] + 9 digits) collides with order and tracking
# numbers, and without this rule an unlabelled bare KVNR in German prose leaks
# through the whole pipeline. The collision is answered structurally instead of
# with context vocabulary: the KVNR's own check digit (§ 290 SGB V, GKV Anlage 1,
# 2023 revision - letter as two digits A=01..Z=26, weights 1,2 alternating from the left,
# two-digit products digit-summed, sum mod 10). A random letter+9-digit order
# number passes that gate 1 time in 10, so the collision class shrinks 10x
# while every real KVNR - which must validate by law - still matches.
_BARE_KVNR_RE = re.compile(r"\b[A-Z]\d{9}\b")


def kvnr_checksum_ok(value: str) -> bool:
    """True if a bare [A-Z]+9-digit candidate carries a valid KVNR check digit."""
    ten = f"{ord(value[0]) - 64:02d}{value[1:9]}"
    total = 0
    for i, ch in enumerate(ten):
        product = int(ch) * (1 if i % 2 == 0 else 2)
        total += product // 10 + product % 10
    return total % 10 == int(value[9])


# The German pension insurance number - the "Versicherungsnummer" of § 147 SGB
# VI, which payslips call the Sozialversicherungsnummer: area number, birth date
# DDMMYY, the initial of the birth name, a two-digit serial and a check digit.
# A payroll row prints it with no label next to it, and there only this rule
# can see it. The SV-Ausweis spaces it "65 170839 J 003", the Deutsche
# Rentenversicherung also sets the check digit apart ("65 170839 J 08 8"), and
# forms and exports join the groups with hyphens. A gap may be empty, hold up to
# three blanks (a fixed-width PDF pads them) or one dash. The check digit is set
# apart only when every gap is a blank. Scanners and typists lowercase the
# letter.
#
# Eight digits, a letter and three digits is also an article or order code,
# so the check digit gates the shape (§ 2 Abs. 6 VKVV): the letter becomes its
# position in the alphabet as two digits (A=01..Z=26), the twelve digits in
# front of the check digit are weighted 2,1,2,5,7,1,2,1,2,1,2,1, and the cross
# sums of the products are added, mod 10. A code of this shape passes 1 time in
# 10.
#
# Neither the birth date nor the area number is checked. The VKVV leaves the
# date of a person whose birth date is not proven, and a date whose serials ran
# out, to the carriers, and a number is never corrected once issued (§ 3), so an
# area number of a carrier that has since merged is still on someone's payslip.
_PENSION_GAP = r"(?:[^\S\n]{0,3}|[^\S\n]?[-\u2010-\u2013\u2212][^\S\n]?)"
_PENSION_BLANK = r"[^\S\n]{1,3}"
_PENSION_NUMBER_RE = re.compile(
    rf"\b(?:\d{{2}}{_PENSION_GAP}\d{{6}}{_PENSION_GAP}[A-Za-z]{_PENSION_GAP}\d{{3}}"
    rf"|\d{{2}}{_PENSION_BLANK}\d{{6}}{_PENSION_BLANK}[A-Za-z]{_PENSION_BLANK}\d{{2}}{_PENSION_BLANK}\d)\b"
)
_PENSION_NUMBER_WEIGHTS = (2, 1, 2, 5, 7, 1, 2, 1, 2, 1, 2, 1)
_NOT_ALNUM_RE = re.compile(r"[^\dA-Za-z]")


def pension_number_checksum_ok(value: str) -> bool:
    """True if a pension insurance number candidate carries a valid check digit."""
    compact = _NOT_ALNUM_RE.sub("", value)
    digits = f"{compact[:8]}{ord(compact[8].upper()) - 64:02d}{compact[9:11]}"
    total = 0
    for digit, weight in zip(digits, _PENSION_NUMBER_WEIGHTS):
        product = int(digit) * weight
        total += product // 10 + product % 10
    return total % 10 == int(compact[11])

# --- Slash dates ------------------------------------------------------------
# US/EU numeric form ("09/15/1978", "05/12/1962"). Even a 24B model leaked one
# of these on the golden set, so this is not a small-model weakness - the shape
# has to be deterministic. Ambiguous d/m vs m/d is irrelevant here: either
# reading is a date, and a date is what gets redacted.
_SLASH_DATE_RE = re.compile(r"\b\d{1,2}/\d{1,2}/\d{2,4}\b")

# --- Internal hostnames -----------------------------------------------------
# "confluence.intern.de/quon" was missed by both models - a shared blind spot,
# which makes it a net candidate rather than a model complaint. Matches a host
# carrying an internal label (intern/internal/corp/local/lan) plus optional
# path. The host is matched, never a bare word: the same corpus case requires
# the standalone product name "QUON" to SURVIVE while the url containing /quon
# is redacted, so anything looser would fail that case from the other side.
#: Labels that mark a host as internal. Longest alternative first - see below.
_INTERNAL_LABELS = ("internal", "intern", "corp", "local", "lan")
_INTERNAL_HOST = (
    # Longest alternative first and a label boundary after it: with "intern"
    # leading, "wiki.internal.acme.com" matched only "wiki.intern" - alternation
    # is leftmost-first, so a shorter alternative silently truncates the host.
    rf"\b(?:[a-z0-9-]+\.)+(?:{'|'.join(_INTERNAL_LABELS)})(?![a-z0-9-])"
    r"(?:\.[a-z0-9-]+)*(?:/\S*)?"
)
# The skip (see "Long runs"). A start that fails has tried the internal label
# behind every dot of its labels; a later start in the same labels has the
# same dots in front of it and fewer of them.
_INTERNAL_HOST_SKIP = r"\b(?=[a-z0-9.-]{<n>})[a-z0-9-]+(?:\.[a-z0-9-]+)*\.?"
_INTERNAL_HOST_RE = _skipping("host", _INTERNAL_HOST, _INTERNAL_HOST_SKIP, re.IGNORECASE)

# An IPv4 address names a host as a hostname does, when the text uses it as one:
# in a URL, with a port, or on a line that names IP addresses ("Die IP lautet
# ...", "IP: a, b") or already holds one of the first two kinds. A bare dotted
# quad is as often a version ("Version 3.2.1.4") or a section number, and is
# left alone. Loopback and 0.0.0.0 identify no machine, as in
# scrubber._looks_like_internal_url.
_OCTET = r"(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)"
_IP_RE = re.compile(
    rf"(?<![\w.])(?P<ip>{_OCTET}(?:\.{_OCTET}){{3}})(?![\w]|\.\d)"
    # A port has two digits at least: "Version 10.0.0.1:2" is a version.
    r"(?P<port>:\d{2,5}(?!\d))?(?P<path>/\S*)?"
)
#: "IP", "IPs", "IPv4", and the "IP" of "IP-Adresse" and "IP address".
_IP_WORD_RE = re.compile(r"\bIP(?:v4|s)?\b")


def _ip_hosts(text: str) -> Iterator[str]:
    candidates = [
        m for m in _IP_RE.finditer(text) if not m.group("ip").startswith("127.") and m.group("ip") != "0.0.0.0"
    ]
    if not candidates:
        return
    breaks = [m.start() for m in re.finditer("\n", text)]

    def line_of(at: int) -> int:
        return bisect_right(breaks, at)

    def used_as_host(m: re.Match) -> bool:
        return bool(m.group("port")) or text.endswith("://", 0, m.start())

    lines = {line_of(m.start()) for m in _IP_WORD_RE.finditer(text)}
    lines |= {line_of(m.start()) for m in candidates if used_as_host(m)}
    for m in candidates:
        if used_as_host(m) or line_of(m.start()) in lines:
            yield _trim_url_tail(m.group(0))

_CLOSERS = {")": "(", "]": "[", "}": "{"}


def _trim_url_tail(value: str) -> str:
    """A URL without the sentence punctuation that follows it.

    The path is matched as "/\\S*", which runs to the next space, so "siehe
    wiki.intern.example/quon." captured the full stop. Trailing punctuation
    is prose, and so is a closing bracket unless the URL opened it.
    """
    while value:
        last = value[-1]
        if last in ".,;:!?'\"":
            value = value[:-1]
        elif last in _CLOSERS and value.count(last) > value.count(_CLOSERS[last]):
            value = value[:-1]
        else:
            break
    return value


# --- Labelled record identifiers --------------------------------------------
# A bare 7-digit number cannot be matched safely (order numbers, article codes),
# and that is exactly why both models walked past "MRN 7734521". The label is
# what makes it safe: only the identifier is emitted, never the label itself - 
# the corpus case requires "MRN" to still be readable in the output.
# Real documents are full of long bare digit runs that the net leaves unmatched,
# deliberately: an 8-digit number is as plausibly an article number, a meter
# reading or an amount as an identifier, and this net already redacts enough.
# The safe lever is the label vocabulary: German paperwork names its
# identifiers, and the label is what makes the number unambiguous. Widened from
# 8 labels to the set that actually appears in insurance, banking, payroll, tax
# and utility documents. group(1) only - the label must stay readable.
#
# VAT ID labels: "USt-IdNr.", "USt-IDNr.", "UStIdNr", "USt-ID", the Austrian
# "UID-Nr." and the English ones. "VAT" and "USt" alone are rates ("USt 19 %"),
# and "UID" alone is a user id unless an Austrian number follows ("ATU...").
# The identifier behind one is a TAX_ID, the type GLiNER gives it as well.
_VAT_LABEL = (
    r"U[Ss]t\.?-?I[Dd]\.?(?:-?N[Rr])?|UID(?:-?N[Rr])?(?=\.?[^\S\n]*:?[^\S\n]*ATU)"
    r"|VAT[- ]?(?:(?:[Rr]eg(?:istration)?|[Ii]dentification|IDENTIFICATION)\.?[^\S\n]?"
    r"(?:[Nn]o|[Nn]umber|NUMBER)|ID|[Nn]o|[Nn]umber)(?![A-Za-z])"
)
_VAT_LABEL_RE = re.compile(_VAT_LABEL)
_WORD_RUN_RE = re.compile(r"\w*")
_LABELLED_ID_RE = re.compile(
    # MORPHEME, not vocabulary. The first version listed ~30 label words read out
    # of 45 real documents. Measured against a holdout the author never inspected,
    # that list covered 5.4% of label+identifier constructions on the tune set and
    # 6.5% on the holdout - so it did not overfit, it simply never scaled: 96
    # distinct label words appear across 45 documents, and German compounds make
    # more on demand ("Vertragskontonummer", "Mandantennummer").
    #
    # CASE-SENSITIVE on purpose. German labels are capitalised nouns, and the
    # identifier must start uppercase/digit - with IGNORECASE the continuation
    # group swallowed ordinary following words ("Kundennummer 4711 bitte" -> "4711
    # bitte"). "id" is not a bare suffix either: "David 12345" would match.
    #
    # Up to two space-separated continuation groups, because real identifiers
    # contain spaces - "Kennzeichen B-XY 1234", "Aktenzeichen 12 O 345/24".
    # Capturing only the first group is worse than missing the whole thing: the
    # entity list shows a hit while the tail stays in the clear.
    r"\b(?:"
    # PDF extraction joins a two-word label and keeps the second capital
    # ("KundenServicenummer", "KundenNr"): one inner capital.
    r"[A-ZÄÖÜ][a-zäöüß]{2,}(?:[A-ZÄÖÜ][a-zäöüß]+)?(?:nummer|Nummer|nr|Nr|kennzeichen|zeichen|konto|kennung)"
    # A scanner loses the capital ("?itgliedsnummer:"); the colon still marks
    # a label, which a lowercase word in prose does not have.
    r"|[a-zäöüß]{3,}(?:nummer|nr|kennzeichen|zeichen|konto|kennung)(?=\.?[^\S\n]*:)"
    r"|" + _VAT_LABEL + r"|Nr|MRN|Police|[A-ZÄÖÜ][a-zäöüß]{1,}-[Ii][Dd]"
    # ENGLISH labels. The rule was German-only, which is a bilingual-product
    # defect rather than a corpus quirk: "Account: 000123456789" and
    # "API key: sk-live-..." carry no German morpheme, so nothing matched.
    # Lowercase-initial variants for the labels that genuinely occur mid-sentence
    # in English ("..., member ID A725..."). German labels are capitalised nouns so
    # they keep their capital; "Case"/"File"/"Ref" stay capital-only on purpose,
    # because lowercase "case 55" / "file 12" collide with ordinary prose.
    r"|[Aa]ccount|[Rr]eference|Ref|[Pp]olicy|[Mm]ember(?:ship)?|[Cc]ustomer"
    r"|[Ii]nvoice|Case|File|[Rr]outing(?:\s+number)?"
    r"|API[ -]?key|Token|Licen[cs]e|Serial"
    # HORIZONTAL whitespace only. "\s" matches a newline, so on a form layout
    # ("Angebots-Nr.: 20240110\nKunden-Nr.: ...") the value group ran past the end of
    # the line and captured "20240110\nK" - a span that no longer matches the text
    # cleanly and is dropped downstream, so the identifier silently stayed in the
    # clear. A label and its value are a LINE-LOCAL construct; a newline ends them.
    # Space, then at most one separator with space of its own. Written as
    # "space, optional separator, space", a run of blanks with no separator
    # in it can be split between the two in as many ways as it has
    # characters, and each split is tried before the match fails.
    r")\.?[^\S\n]*(?:[:#\-][^\S\n]*)?"
    # First group allows a short run ("Aktenzeichen 12 O 345/24" starts with two
    # digits); the label itself is the strong signal, so the identifier does not
    # need to carry the length requirement as well.
    # The continuation token must not be the first letter of an ordinary word:
    # on a merged two-column line ("Kunden-Nr.: 10023 Seite: 1 von 3") it captured
    # "10023 S" - the S of "Seite". A real identifier fragment is not followed by
    # lowercase ("B-XY 1234", "12 O 345/24" both still match).
    # A dot belongs to an identifier only between two of its characters
    # ("12.345.678"), so no group ends in one. "Vers.-Nr. A123456789. Anschrift"
    # captured "A123456789." and the placeholder took the sentence's full stop;
    # with a capitalised token behind it ("Kundennummer 4711. BGH hat") the dot
    # also let the next sentence in as a continuation group.
    # A scanner puts a space behind such a dot ("12. 345. 678", "A-12. B-34"),
    # so a dot and space may still join two groups when the second one holds a
    # digit. Capitals alone there start a sentence ("BGH"); a group with a
    # digit is far more often the rest of the number, and reading it the other
    # way would leave that rest readable.
    r"((?:[A-ZÄÖÜ0-9][A-ZÄÖÜ0-9\-/.]*[A-ZÄÖÜ0-9\-/]"
    r"|[A-ZÄÖÜ0-9](?=\.[^\S\n]+[A-ZÄÖÜ\-/.]*[0-9]))"
    # A group of letters ends where its token ends. Cut inside a word it takes
    # the head of the next label: "Kundennummer: 4711 KV-Nummer: 12" gave
    # "4711 KV-". A group may end on a digit in front of a word, or the regex
    # backtracks to a shorter group that the span search cannot place
    # ("2024 0815-Erstattung" gave "2024 081", and nothing was redacted).
    r"(?:(?:[^\S\n]+|\.[^\S\n]+(?=[A-ZÄÖÜ\-/.]*[0-9]))[A-ZÄÖÜ0-9]"
    r"(?:[A-ZÄÖÜ0-9\-/.]*[A-ZÄÖÜ0-9\-/])?(?:(?<=\d)|(?!-?[A-Za-zÄÖÜäöüß]))(?![a-zäöüß])){0,2}"
    # Numbers printed in groups of digits have more groups than that:
    # "DE 123 456 789", "Steuernummer 12 345 678 901".
    r"(?:[^\S\n]+\d{1,4}(?![\w]|[.,]\d)){0,2})",
)

# US Social Security number. A published, fixed national format - the same class
# of universal shape as an IBAN, not a pattern read off one test case. Excludes
# the ranges the SSA never issues (000/666/900-999 area, 00 group, 0000 serial),
# which is what keeps it off ordinary hyphenated numbers.
_SSN_RE = re.compile(
    r"\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b"
)

# IBANs that Presidio's recogniser cannot confirm, because it checks the check
# digits. A masked IBAN ("DE12 **** **** **** **34 56", "DE12 XXXX ...") still
# shows the bank and the end of the account; the mask is what breaks the check.
_MASKED_IBAN_RE = re.compile(
    r"(?<![\w*•])[A-Z]{2}[0-9*•]{2}"
    r"(?:[0-9A-Z*•]{11,30}|(?:[^\S\n][0-9A-Z*•]{4}){2,7}(?:[^\S\n][0-9A-Z*•]{1,3})?)(?![\w*•])"
)
_IBAN_MASK_RE = re.compile(r"[*•]|XXXX")
#: Visible digits a masked IBAN keeps at least, so a mask alone is not one.
_MASKED_IBAN_MIN_DIGITS = 4
_iban_countries: frozenset[str] | None = None


def _is_iban_country(code: str) -> bool:
    """Whether an IBAN can start with ``code``, by Presidio's table of formats.

    A masked card number ("XX12 **** **** 3456") has the masked IBAN's shape
    but no country in front. Without the table every code counts: the value
    is redacted either way, only its type is at stake.
    """
    global _iban_countries
    if _iban_countries is None:
        try:
            from presidio_analyzer.predefined_recognizers.generic.iban_patterns import regex_per_country
        except ImportError:
            try:
                from presidio_analyzer.predefined_recognizers.iban_patterns import regex_per_country
            except ImportError:
                regex_per_country = {}
        _iban_countries = frozenset(regex_per_country)
    return not _iban_countries or code in _iban_countries


# A German IBAN whose "DE" is in another column of the layout: twenty digits,
# accepted only when "DE" in front of them gives the right check digits. A
# random run of twenty digits passes one time in 97. The twenty can sit in a
# longer row of numbers ("Konto 2 89 3704 ..."), so every group of two that
# opens a run of exactly twenty digits is tried. A group in front of "." or ","
# and a digit is an amount or a date and ends the row.
_DIGIT_ROW_RE = re.compile(r"(?<![\w.,])\d+(?:[^\S\n]\d+)*(?![\w]|[.,]\d)")
_DIGIT_GROUP_RE = re.compile(r"\d+")
_IBAN_BODY_DIGITS = 20


def _german_iban_bodies(text: str) -> Iterator[str]:
    for row in _DIGIT_ROW_RE.finditer(text):
        groups = [g.span() for g in _DIGIT_GROUP_RE.finditer(text, row.start(), row.end())]
        for i, (start, first_end) in enumerate(groups):
            if first_end - start not in (2, _IBAN_BODY_DIGITS):
                continue
            digits, j = 0, i
            while j < len(groups) and digits < _IBAN_BODY_DIGITS:
                digits += groups[j][1] - groups[j][0]
                j += 1
            g_end = groups[j - 1][1]
            if digits == _IBAN_BODY_DIGITS:
                body = "".join(text[start:g_end].split())
                # iban_check_digits_ok("DE" + body), with "DE" as the number 1314.
                if int(body[2:] + "1314" + body[:2]) % 97 == 1:
                    yield text[start:g_end]


def iban_check_digits_ok(iban: str) -> bool:
    """The ISO 13616 check: the IBAN read as a number is 1 modulo 97."""
    compact = "".join(iban.split()).upper()
    if len(compact) < 5 or not compact.isalnum():
        return False
    return int("".join(str(int(c, 36)) for c in compact[4:] + compact[:4])) % 97 == 1

# API keys and tokens by their VENDOR-DEFINED prefix. These are documented,
# stable formats (Stripe, GitHub, Slack, AWS) - a token is a credential wherever
# it appears, label or no label, which is why this does not depend on the
# surrounding words the way the labelled-identifier rule does.
_API_KEY_RE = re.compile(
    r"\b(?:"
    r"[sprk]k_(?:live|test)_[A-Za-z0-9]{8,}"        # stripe-style, underscore
    # OpenAI ships both "sk-proj-..." and a bare "sk-" + random run; requiring the
    # live/test/proj infix matched only the former, so real keys walked through.
    r"|sk-[A-Za-z0-9][A-Za-z0-9\-]{15,}"           # sk-proj-... AND bare sk-...
    r"|gh[pousr]_[A-Za-z0-9]{16,}"                  # github
    r"|xox[baprs]-[A-Za-z0-9\-]{10,}"               # slack
    r"|AKIA[0-9A-Z]{16}"                            # aws access key id
    r")\b"
)

# A JWT: three base64url segments with dots between them. It is a pattern of
# its own because of its cost. A start reads the first segment to its end to
# learn whether a dot follows, and "eyJ-eyJ-eyJ-..." offers a start every
# four characters.
#
# The skip takes the whole first segment. A later start in it would read to
# the same end and meet the same dot and the same two segments behind it, so
# it fails where this one failed.
_JWT_SEGMENT = r"[A-Za-z0-9_\-]"
_JWT = rf"\beyJ{_JWT_SEGMENT}{{10,}}\.{_JWT_SEGMENT}{{10,}}\.{_JWT_SEGMENT}{{10,}}\b"
_JWT_SKIP = rf"\beyJ{_JWT_SEGMENT}{{<n>,}}"
_JWT_RE = _skipping("jwt", _JWT, _JWT_SKIP)


def _next_jwt(text: str, at: int) -> re.Match | None:
    while (match := _JWT_RE.search(text, at)) is not None:
        if match.group("jwt") is not None:
            return match
        at = match.end()
    return None


def _credentials(text: str) -> Iterator[str]:
    """Keys and JWTs in the order one pattern holding both would find them:
    the leftmost first, and none that starts inside the one before it."""
    key, token = _API_KEY_RE.search(text), _next_jwt(text, 0)
    while key is not None or token is not None:
        first = key if token is None or (key is not None and key.start() < token.start()) else token
        yield first.group(0)
        at = first.end()
        if key is not None and key.start() < at:
            key = _API_KEY_RE.search(text, at)
        if token is not None and token.start() < at:
            token = _next_jwt(text, at)

# NAME=value secret assignments - the .env / CI-variable / shell-export shape.
# This is what every secret scanner keys on, and it is orthogonal to the vendor
# prefixes above: the label declares the value is a secret even when the value
# itself has no recognisable form. Only the value is captured, so "API_KEY=" stays
# readable in the placeholder text while the secret goes.
#
# Deliberately not extended to catch bare password-shaped strings. The corpus
# also contains values like "P@ss1234word" that carry no label and no vendor
# prefix; any regex matching those would be fitted to the generator's template
# and would fire on ordinary prose in the real world. Those are a semantic call,
# and they belong to the model tier, not here.
_SECRET_ASSIGN_RE = re.compile(
    r"\b(?:API[_ -]?KEY|SECRET(?:[_ -]?KEY)?|ACCESS[_ -]?TOKEN|AUTH[_ -]?TOKEN|TOKEN"
    r"|PASSWORD|PASSWD|PWD|CLIENT[_ -]?SECRET)"
    r"\s*[=:]\s*"
    r"[\"']?([^\s\"';,]{6,})",
    re.IGNORECASE,
)

_STREET_SUFFIX = (
    r"(?:stra(?:ß|ss)e|str\.|weg|platz|allee|gasse|ring|damm|ufer|steig|"
    r"chaussee|wall|markt|hof|graben)"
)
#: Does any token END in a street-type morpheme ("Poststraße", "Hartmannstr.",
#: "Am Marktplatz")? Public because the ADDRESS gate in scrubber.py needs the
#: same morphology the net uses - a second list would drift. This is the rule
#: (morpheme) side of address evidence; the digit and PROPN sides live with the
#: gate.
# The lookbehind says "a word character in front" without reading the token up
# to the ending from every position in it.
_STREET_NAME_TOKEN_RE = re.compile(rf"(?<=\w){_STREET_SUFFIX}\.?$", re.IGNORECASE)


def looks_like_street_name(value: str) -> bool:
    return any(_STREET_NAME_TOKEN_RE.search(tok) for tok in value.split())


# Two shapes of German street name:
#   glued    - "Poststraße", "Hartmannstr."          (one word ending in the morpheme)
#   hyphened - "Bertha-von-Suttner-Str.", "Willy-Brandt-Platz", "Kurt-Schumacher-Damm"
# The hyphen chain starts capitalised, may contain lowercase particles (von, zu,
# van), and ends with the suffix as its own segment. The beta caught the gap the
# glued-only rule left: on a real pension letter only "Str. 1" was masked while
# the name-bearing "Bertha-von-Suttner-" stayed readable - the sensitive half of
# the address was exactly the half that leaked.
# The standalone suffix segment is capitalised ("-Str.", "-Platz"), unlike the
# glued form ("...straße"), so the hyphen branch scopes (?i:) to the suffix only - 
# whole-pattern IGNORECASE would let "ehepartner. 1"-shaped text in.
_STREET_WORD = (
    rf"(?:[A-ZÄÖÜ][a-zäöüß]+(?:-[A-Za-zÄÖÜäöüß]+){{0,4}}-(?i:{_STREET_SUFFIX})"
    rf"|[A-ZÄÖÜ][a-zäöüß]+{_STREET_SUFFIX})"
)
# Same newline trap as the labelled-ID rule: "\s" let the postcode+city branch
# match a 5-digit CUSTOMER NUMBER at the end of one line against the capitalised
# first word of the NEXT one - "10023\nSeite" was redacted as an address, which
# both mislabelled the number and swallowed "Seite". An address sits on one line.
#: The street of a "street + house number" value: "Rehbergplatz" in
#: "Rehbergplatz 4, 16999 Talbach".
_STREET_HEAD_RE = re.compile(rf"^({_STREET_WORD})[^\S\n]\d")


def street_of_address(value: str) -> str | None:
    m = _STREET_HEAD_RE.match(value.strip())
    return m.group(1) if m else None


_ADDRESS_RE = re.compile(
    rf"\b{_STREET_WORD}[^\S\n]\d{{1,4}}(?:[^\S\n]?[a-z])?\b"
    rf"|\b\d{{5}}[^\S\n][A-ZÄÖÜ][a-zäöüß]+(?:[^\S\n][A-ZÄÖÜ][a-zäöüß]+)?\b"
)

# OCR splits an address at the last dot - "service@pension-services. de",
# "info@nuernberger. de" - and Presidio's recogniser requires "\S" throughout, so
# a scanned letterhead leaked every address on it. Real documents are scanned
# documents, so this is not an edge case.
#
# Two guards keep it from eating prose. The TLD must be LOWERCASE: German
# sentences capitalise, so "Schreib an a@b. Der Termin..." cannot end up with "Der"
# as a TLD. And only HORIZONTAL space is tolerated - a line break is a new line,
# not a split address.
_OCR_EMAIL = (
    r"\b[A-Za-z0-9._%+\-]+[^\S\n]*@[^\S\n]*"
    r"[A-Za-z0-9\-]+(?:[^\S\n]*\.[^\S\n]*[A-Za-z0-9\-]+)*"
    r"[^\S\n]*\.[^\S\n]*[a-z]{2,24}\b"
)
# The skip (see "Long runs"). The part in front of the "@" is read to the end
# of its run from any start in it, and what follows that end does not depend
# on the start: if one start fails, all of them do.
_OCR_EMAIL_SKIP = r"\b[A-Za-z0-9._%+\-]{<n>,}"
_OCR_EMAIL_RE = _skipping("email", _OCR_EMAIL, _OCR_EMAIL_SKIP)

# The lowercase-TLD guard assumes the next sentence starts with a capital. A
# message typed in lowercase does not: "... goes to r.baker@fennimore.example.
# mark it paid" matched through ". mark", and the placeholder took the full
# stop and the first word of the next sentence. Casing cannot tell a split TLD
# from a sentence start there, so the domain does: the first dot with space
# around it ends the address when the address before it is complete and
# written without spaces, and one word is all that follows it in the match.
#
# "Complete" is read from the public suffix list bundled with tldextract, the
# registry Presidio's own e-mail recogniser validates against; nothing is
# fetched. Every other match is kept whole. Its ending may be a TLD the
# scanner garbled ("info@firma. corn"), a scanner that spaced one dot may
# have spaced the next ("info@stadtwerke. koeln. de"), and what follows the
# gap may be the rest of the host ("x@mail.corp. firma.de"). A cut can
# therefore uncover one label, never more.
_EMAIL_DOT_RE = re.compile(r"([^\S\n]*\.[^\S\n]*)")
#: TLDs that exist by reservation, not registration (RFC 2606, RFC 6762), plus
#: the internal labels: an address under one of them is complete as well.
_UNREGISTERED_TLDS = frozenset({"example", "test", "invalid", "localhost", *_INTERNAL_LABELS})
#: Labels handed to the suffix lookup. The longest rule in the list has four,
#: a wildcard adds one, the domain in front of it one more. A fixed number
#: keeps the lookup independent of how many labels the match has.
_SUFFIX_LABELS = 6
_suffix_extract = None
_suffix_extract_failed = False


def _get_suffix_extract():
    global _suffix_extract, _suffix_extract_failed
    if _suffix_extract is None and not _suffix_extract_failed:
        try:
            import tldextract

            _suffix_extract = tldextract.TLDExtract(suffix_list_urls=(), cache_dir=None)
        except Exception:  # noqa: BLE001 - without the list every match is kept whole
            logger.warning("public suffix list unavailable - e-mail matches are not trimmed")
            _suffix_extract_failed = True
    return _suffix_extract


def email_has_public_suffix(value: str) -> bool:
    """Presidio's e-mail check - the domain ends in a public suffix - on the bundled list.

    Presidio's own check calls tldextract's default extractor, which downloads
    the list whenever its cache is empty, with no timeout of its own. Without
    the list the match is kept: a redaction too many, not an address sent on.
    The whole match is looked up, as Presidio does: tldextract ends the host
    at a "?", "/" or "#", so a local part holding one fails the check.
    """
    extract = _get_suffix_extract()
    if extract is None:
        return True
    return extract(value).fqdn != ""


def _address_of_email_match(value: str) -> str:
    """An OCR-tolerant e-mail match without the sentence that follows it."""
    extract = _get_suffix_extract()
    if extract is None:
        return value
    local, at, domain = value.partition("@")
    lead = domain[: len(domain) - len(domain.lstrip())]
    parts = _EMAIL_DOT_RE.split(domain.lstrip())
    labels, seps = parts[0::2], parts[1::2]
    gap = next((i for i, sep in enumerate(seps, start=1) if sep != "."), None)
    if gap is None or gap < 2 or len(labels) != gap + 1:
        return value
    parsed = extract(".".join(labels[max(0, gap - _SUFFIX_LABELS) : gap]))
    if labels[gap - 1].lower() in _UNREGISTERED_TLDS or (parsed.domain and parsed.suffix):
        return local + at + lead + ".".join(labels[:gap])
    return value


# Text extraction drops the space between two fields of a letterhead or a form
# and glues the next one onto an address: "max.muster@example.org01701234567",
# "info@talbach.deTelefon". Read as one token, "org0170..." is no TLD, neither
# e-mail pattern matches, and every rule anchored on a word boundary misses what
# follows: a phone number, a postcode, a pension insurance number. So the net
# reads the text with a line break at each such seam, the one text extraction
# lost. The rules read a line at a time, so no match runs across a seam. The
# values found are placed in the original text by scrubber.find_spans, which
# treats the seam the same way.
#
# A seam is where a TLD that exists, by the public suffix list or by
# reservation, meets a digit, a capital after its last lowercase letter, or a
# capitalised word after its last capital ("ORGAm Markt"). "rails@7.1.0.beta1"
# is a version, not an address. A TLD is lowercase, capitalised or all
# capitals, so it never runs across the case change. What a dot and a letter
# follow is the next label of the domain ("example2.de"). With blanks in the
# domain the TLD is lowercase, as in _OCR_EMAIL. A capital opens no seam in two
# kinds of code, where ".to" and ".is" are TLDs: Kotlin's labelled this or super
# in front of a class name ("this@MainActivity.toString()"), and the matrix
# product with blanks around it ("x @ self.toTensor()"). A seam search starts
# only at an "@", and a domain holds none, so the searches do not overlap and
# the time stays linear.
_GLUED_SEAM_RE = re.compile(
    r"@[^\S\n]*[A-Za-z0-9\-]+(?:[^\S\n]*\.[^\S\n]*[A-Za-z0-9\-]+)*[^\S\n]*\.[^\S\n]*"
    r"([a-z]{2,24}|[A-Z][a-z]{1,23}|[A-Z]{2,24})"
    r"(?=\d|(?<=[a-z])[A-ZÄÖÜ]|(?<=[A-Z])[A-ZÄÖÜ][a-zäöüß])(?![A-Za-z0-9\-]*\.[A-Za-z])"
)
_HAS_BLANK_RE = re.compile(r"\s")
_KOTLIN_LABEL_RE = re.compile(r"(?<![\w.])(?:this|super)\Z")


def _is_code(text: str, match: re.Match) -> bool:
    at, domain = match.start(), match.group(0)
    if domain[1:].lstrip()[:1].isupper() and _KOTLIN_LABEL_RE.search(text, max(0, at - 6), at):
        return True
    return text[at - 1 : at].isspace() and domain[1:2].isspace()


def _seam_after(match: re.Match) -> bool:
    text, domain, tld = match.string, match.group(0), match.group(1)
    if _HAS_BLANK_RE.search(domain) and not tld.islower():
        return False
    if text[match.end()].isalpha() and _is_code(text, match):
        return False
    labels = _EMAIL_DOT_RE.split(domain[1:].strip())[0::2]
    if labels[-1].lower() in _UNREGISTERED_TLDS:
        return True
    extract = _get_suffix_extract()
    if extract is None:  # without the list, an address that leaks is worse than a split version string
        return True
    parsed = extract(".".join(labels[-_SUFFIX_LABELS:]))
    return bool(parsed.domain and parsed.suffix)


def _open_glued_seams(text: str) -> str:
    """``text`` with a line break between an address's TLD and a field glued to it."""
    if "@" not in text:
        return text
    seams = [m.end() for m in _GLUED_SEAM_RE.finditer(text) if _seam_after(m)]
    if not seams:
        return text
    starts = [0, *seams]
    return "\n".join(text[a:b] for a, b in zip(starts, [*seams, len(text)]))


#: The "PLZ Stadt" half of _ADDRESS_RE, on its own, as an ANCHOR for the street
#: line that precedes it. Kept in sync with the branch above deliberately - this
#: rule is meaningless without a confirmed postcode.
_PLZ_CITY_RE = re.compile(
    r"\b\d{5}[^\S\n][A-ZÄÖÜ][a-zäöüß]+(?:[^\S\n][A-ZÄÖÜ][a-zäöüß]+)?\b"
)

#: "Am Dünenwald 60", "Hartmannstr. 27", "Dorfstraße 3a" - a capitalised word (or
#: two, for "Am Alten Markt 4") plus a house number. No suffix vocabulary: the
#: postcode anchor is what makes this safe, so the shape can stay general.
_STREET_LINE_RE = re.compile(
    r"(?:[A-ZÄÖÜ][a-zäöüß.\-]+[^\S\n]){1,3}\d{1,4}[a-z]?(?=[^\w]|$)"
)

#: How far back to look for the street line. One address block, not a whole form.
_STREET_LOOKBACK = 120


def _lines_in_front_of(text: str, at: int) -> list[tuple[int, str]]:
    """The line above ``at`` and the part of its own line in front of it, each
    with the position in the text where it starts.

    Same line, or exactly one line up - no further, or a form's unrelated rows
    above an address block start matching. The position comes along because
    the label spans a street line is checked against are positions in the
    text: a position inside the line, compared with them, says "claimed" for
    whatever label sits that far from the top of the text.
    """
    lines = text[max(0, at - _STREET_LOOKBACK) : at].rsplit("\n", 2)[-2:]
    start = at - sum(len(line) for line in lines) - (len(lines) - 1)
    placed = []
    for line in lines:
        placed.append((start, line))
        start += len(line) + 1
    return placed

#: Words that begin a LAYOUT row, not a street. "Seite 1" directly above a
#: postcode line matches the street shape perfectly, and forms are full of such
#: rows. Note what this list is and is not: it is document furniture - small,
#: closed and stable - not a vocabulary of street names, which is the thing this
#: rule exists to avoid needing. It does not grow when Germany invents a street.
_LAYOUT_ROW_WORDS = frozenset(
    {
        "seite", "blatt", "pos", "position", "nr", "anlage", "datum", "stand",
        "tel", "telefon", "fax", "mobil", "raum", "zimmer", "kunde", "auftrag",
        "rechnung", "angebot", "konto", "betrag", "summe", "artikel", "menge",
    }
)


def _is_layout_row(candidate: str) -> bool:
    first = candidate.strip().split(" ", 1)[0].rstrip(".:").lower()
    return first in _LAYOUT_ROW_WORDS

# Lazily-instantiated recognizers (constructed on first use).
# Presidio's e-mail pattern, in the parts the bounded form below is built from:
# a character the local part may open and close with, one it may hold, and the
# domain.
_EMAIL_EDGE = r"[!#$%&'*+\-/=?^_`{|}~\w]"
_EMAIL_INNER = r"[!#$%&'*+\-/=?^_`{|}~\.\w]"
_EMAIL_DOMAIN = r"\w+(?:-+\w+)*(?:\.\w+(?:-+\w+)*)+"
#: The pattern presidio-analyzer ships, to notice when it changes.
_PRESIDIO_EMAIL_PATTERN = (
    rf"\b((({_EMAIL_EDGE})|({_EMAIL_EDGE}{_EMAIL_INNER}{{0,}}{_EMAIL_EDGE}))[@]{_EMAIL_DOMAIN})\b"
)
# The same language in a form that fails in linear time. Presidio's local part
# is "one character, or first + any + last"; its engine backtracks that second
# branch in quadratic time when a long run ends in a dot before the "@". With
# the tail in an optional group it does not.
#
# The second alternative is the skip (see "Long runs"). The local part is
# read to the "@" from any start in its run and what follows does not depend
# on the start, so one failed start speaks for the rest of the run. The skip
# opens with a character the local part may open with: at a dot the pattern
# has not been tried.
def _bounded_email_pattern(long_run: int = _LONG_RUN) -> str:
    return (
        rf"\b(?:{_EMAIL_EDGE}(?:{_EMAIL_INNER}{{0,}}{_EMAIL_EDGE})?[@]{_EMAIL_DOMAIN}\b"
        rf"|{_EMAIL_EDGE}{_EMAIL_INNER}{{{long_run - 1},}})"
    )


def _bounded_email_recognizer(email_recognizer: type, pattern: type):
    """Presidio's e-mail recogniser, bounded on long runs.

    Presidio's own pattern needs a minute for 20,000 characters of "a.a.a."
    in front of an "@", and then gives up on the whole text: its timeout
    drops the pattern, and a real address further down goes undetected.

    If a new version of Presidio ships another pattern, the stock recogniser
    is used, still checking domains on the bundled list, and a test fails.
    """
    stock = email_recognizer.PATTERNS[0]
    if len(email_recognizer.PATTERNS) != 1 or stock.regex != _PRESIDIO_EMAIL_PATTERN:
        logger.warning("Presidio's e-mail pattern changed - long runs are not bounded.")
        recognizer = email_recognizer()
        recognizer.validate_result = email_has_public_suffix
        return recognizer

    class BoundedEmailRecognizer(email_recognizer):
        def analyze(self, text, entities, nlp_artifacts=None, regex_flags=None):
            if "@" not in text:
                return []
            return super().analyze(text, entities, nlp_artifacts, regex_flags)

        def validate_result(self, pattern_text):
            # A skipped run is a match of the pattern too; it holds no "@".
            return "@" in pattern_text and email_has_public_suffix(pattern_text)

    return BoundedEmailRecognizer(patterns=[pattern(stock.name, _bounded_email_pattern(), stock.score)])


_recognizers: list | None = None
_import_failed = False

# Tab, no-break and narrow no-break spaces, the figure and thin spaces of
# typeset numbers.
_OTHER_BLANKS = str.maketrans({ch: " " for ch in "\t    "})


def _get_recognizers() -> list:
    global _recognizers, _import_failed
    if _import_failed:
        return []
    if _recognizers is None:
        # Imported lazily so the service starts even if presidio-analyzer is
        # not installed; the fallback path is only hit when Ollama is down.
        try:
            from presidio_analyzer import Pattern
            from presidio_analyzer.predefined_recognizers import (
                EmailRecognizer,
                IbanRecognizer,
                PhoneRecognizer,
            )
        except ImportError:
            logger.error(
                "presidio-analyzer is not installed — fallback detection disabled "
                "(install it to enable EMAIL/PHONE/IBAN fallback)."
            )
            _import_failed = True
            return []

        _recognizers = [
            _bounded_email_recognizer(EmailRecognizer, Pattern),
            PhoneRecognizer(),
            IbanRecognizer(),
        ]
    return _recognizers


def detect_safety_net(text: str) -> list[dict]:
    """Deterministic detection: EMAIL/PHONE/IBAN (Presidio) + optional amounts.

    Returns a list of ``{type, value, score}`` dicts using QUON entity types.
    Used both as the safety net (alongside the LLM) and as the Ollama-down
    fallback; the caller decides whether to emit the fallback log.
    """
    detected: list[dict] = []
    seen: set[tuple[str, str]] = set()
    # Values only leave this function, so the rules may read a copy.
    text = _open_glued_seams(text)

    def _add(quon_type: str, value: str, score: float) -> None:
        value = value.strip()
        if not value:
            return
        # Dotted dates validate as phones in Presidio - never emit them as PHONE.
        if quon_type == "PHONE" and looks_like_date(value):
            return
        key = (quon_type, value.lower())
        if key in seen:
            return
        seen.add(key)
        detected.append({"type": quon_type, "value": value, "score": float(score)})

    for recognizer in _get_recognizers():
        # nlp_artifacts=None -> pure pattern matching, no spaCy required.
        results = recognizer.analyze(text=text, entities=recognizer.supported_entities, nlp_artifacts=None)
        for res in results:
            quon_type = _PRESIDIO_TO_QUON.get(res.entity_type)
            if quon_type is not None:
                _add(quon_type, text[res.start : res.end], res.score)

    # The IBAN pattern takes only " " or "-" between the groups, so it also
    # reads a copy with the other blanks as spaces. Only the IBAN rule: a tab
    # ends a table cell, and its length and check digits reject a match that
    # runs into the next one, where a phone match would swallow the cell. The
    # copy has the text's length, so a match is cut from the text in place.
    plain = text.translate(_OTHER_BLANKS)
    if plain != text:
        for recognizer in _get_recognizers():
            if "IBAN_CODE" in recognizer.supported_entities:
                for res in recognizer.analyze(text=plain, entities=["IBAN_CODE"], nlp_artifacts=None):
                    _add("IBAN", text[res.start : res.end], res.score)

    if settings.safety_net_amounts:
        for match in _AMOUNT_RE.finditer(text):
            if match.group("amount") is not None:
                _add("FINANCIAL_AMOUNT", match.group("amount"), 0.85)

    # Supplement Presidio with format-based phone catches it validates away.
    for match in _PHONE_SUPPLEMENT_RE.finditer(text):
        _add("PHONE", match.group(0).strip(), 0.8)
    for match in _PAREN_AREA_PHONE_RE.finditer(text):
        if sum(c.isdigit() for c in match.group(0)) >= _PHONE_MIN_DIGITS:
            _add("PHONE", match.group(0).strip(), 0.8)

    for match in _MASKED_IBAN_RE.finditer(text):
        value = match.group(0)
        if _IBAN_MASK_RE.search(value) and sum(c.isdigit() for c in value) >= _MASKED_IBAN_MIN_DIGITS:
            # A masked number with no IBAN country in front is still a number.
            _add("IBAN" if _is_iban_country(value[:2]) else "OTHER", value, 0.85)
    for body in _german_iban_bodies(text):
        _add("IBAN", body, 0.85)

    # Honorific + Capitalized name: names spaCy misses on bare title+surname.
    for match in _TITLED_NAME_RE.finditer(text):
        _add("PERSON", match.group("name").strip(), 0.8)

    # Street addresses (street+number, PLZ+city) - model-independent.
    if settings.safety_net_addresses:
        # A 5-digit number that a label already claimed is an identifier, not a
        # postcode. PDF extraction of a two-column form merges the columns onto
        # one line - "Kunden-Nr.: 10023 Seite: 1 von 3" - and the postcode branch
        # then read "10023 Seite" as PLZ+city: it mislabelled the customer number
        # AND swallowed "Seite". Making the rule line-local fixed the version of
        # this that spanned a newline; this fixes the same-line one. Specificity
        # wins: an explicit label beats a shape guess.
        # The spans come in text order and do not overlap, so the only one
        # that can reach into [start, end) is the first that ends behind
        # start. Comparing against every span costs addresses times labels.
        labelled_spans = [m.span(1) for m in _LABELLED_ID_RE.finditer(text)]
        labelled_ends = [e for _, e in labelled_spans]

        def _claimed_by_a_label(start: int, end: int) -> bool:
            first = bisect_right(labelled_ends, start)
            return first < len(labelled_spans) and labelled_spans[first][0] < end

        for match in _ADDRESS_RE.finditer(text):
            if _claimed_by_a_label(*match.span()):
                continue
            _add("ADDRESS", match.group(0).strip(), 0.8)

        # POSTCODE-ANCHORED STREET LINE. The street-suffix list ("...straße",
        # "...weg", "...platz"...) is a vocabulary, and German street names run out of
        # it fast - "Am Dünenwald 60" ends in "-wald" and was missed, so the city
        # line was redacted while the street line survived: a half-removed
        # address, the worst outcome. This rule is STRUCTURAL instead: whatever
        # sits immediately before a CONFIRMED "PLZ Stadt" match, on the same line
        # or the line above, and looks like "Word 60", is that address's street.
        # It needs no street vocabulary at all and cannot fire on its own - the
        # postcode has to be there first, which is what bounds the FP risk.
        for match in _PLZ_CITY_RE.finditer(text):
            for line_start, line in _lines_in_front_of(text, match.start()):
                m = _STREET_LINE_RE.search(line)
                if (
                    m
                    and not _claimed_by_a_label(line_start + m.start(), line_start + m.end())
                    and not _is_layout_row(m.group(0))
                ):
                    _add("ADDRESS", m.group(0).strip(), 0.75)
                    break

    # Written dates and prefixed insurance ids - see the pattern comments above.
    if settings.safety_net_spelled_dates:
        for match in _SPELLED_DATE_RE.finditer(text):
            _add("DATE", match.group(0).strip(), 0.8)

    for match in _INSURANCE_ID_RE.finditer(text):
        _add("INSURANCE_ID", match.group(0).strip(), 0.85)

    # Bare KVNR - only with a valid check digit (see the pattern comment).
    for match in _BARE_KVNR_RE.finditer(text):
        if kvnr_checksum_ok(match.group(0)):
            _add("INSURANCE_ID", match.group(0), 0.85)

    for match in _PENSION_NUMBER_RE.finditer(text):
        if pension_number_checksum_ok(match.group(0)):
            _add("INSURANCE_ID", match.group(0), 0.85)

    if settings.safety_net_spelled_dates:
        for match in _SLASH_DATE_RE.finditer(text):
            _add("DATE", match.group(0).strip(), 0.8)
        for match in _DOTTED_DATE_RE.finditer(text):
            _add("DATE", match.group(0).strip(), 0.8)

    for match in _INTERNAL_HOST_RE.finditer(text):
        if match.group("host") is not None:
            _add("INTERNAL_URL", _trim_url_tail(match.group("host").strip()), 0.85)

    for host in _ip_hosts(text):
        _add("INTERNAL_URL", host, 0.85)

    # group(1) only - the label ("MRN") must survive, the identifier must not.
    for match in _LABELLED_ID_RE.finditer(text):
        start, end = match.span(1)
        # The span search places a value only at word boundaries, and drops
        # one that ends inside a word ("4711 0815Seite"): the identifier would
        # stay readable. The rest of that word goes with it.
        if text[end - 1].isalnum():
            end = _WORD_RUN_RE.match(text, end).end()
        # No alternative in front of the VAT labels matches where one of them
        # does, so a VAT label matching at the start is the one the rule took.
        kind = "TAX_ID" if _VAT_LABEL_RE.match(text, match.start()) else "OTHER"
        _add(kind, text[start:end].strip(), 0.8)

    for match in _SSN_RE.finditer(text):
        _add("TAX_ID", match.group(0).strip(), 0.9)

    for credential in _credentials(text):
        _add("CREDENTIAL", credential.strip(), 0.9)

    for match in _SECRET_ASSIGN_RE.finditer(text):
        _add("CREDENTIAL", match.group(1).strip(), 0.9)

    # Not finditer: a trimmed match ends before the regex match does, and the
    # text in between can be the start of the next address.
    at = 0
    while "@" in text and (match := _OCR_EMAIL_RE.search(text, at)) is not None:
        if match.group("email") is None:
            at = match.end()
            continue
        address = _address_of_email_match(match.group("email"))
        _add("EMAIL", address.strip(), 0.9)
        at = match.start() + len(address)

    return detected
