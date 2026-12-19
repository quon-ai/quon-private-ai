"""Core scrubbing logic: locate LLM/fallback entities and pseudonymize them.

The actual string replacement is delegated to Presidio Anonymizer, which is
used *only* for deterministic, position-based replacement (no detection).
"""

from __future__ import annotations

import asyncio
import bisect
import logging
import re
import unicodedata
import time

from presidio_anonymizer import AnonymizerEngine
from presidio_anonymizer.entities import OperatorConfig, RecognizerResult

import fallback
import ner
from config import settings
from models import Entity, ScrubMetadata, ScrubOptions, ScrubResponse
from ner_gazetteer import INTERROGATIVES

logger = logging.getLogger("quon.scrubber")

# --- Placeholder mapping + catalog ---------------------------------------
# Single source of truth: entities.py (ENTITY_TYPES). Re-exported here so
# existing importers (main.py, tests) keep working. Contributing a new entity
# type: see entities.py's module docstring.
from entities import ENTITY_CATALOG, PLACEHOLDERS  # noqa: F401  (re-export)

_GENERIC_PLACEHOLDER = "[PII]"

# Short, underscore-free labels for the "indexed" style: [PERSON_1], [AMOUNT_2] ...
# (kept regex-simple - [A-Z]+_\d+ - so the client can re-index and re-hydrate.)
INDEXED_LABELS: dict[str, str] = {
    "PERSON": "PERSON",
    "EMAIL": "EMAIL",
    "PHONE": "PHONE",
    "IBAN": "IBAN",
    "ROUTING": "ROUTING",
    "FINANCIAL_AMOUNT": "AMOUNT",
    "DATE": "DATE",
    "PIN": "PIN",
    "INTERNAL_URL": "URL",
    "CREDENTIAL": "CRED",
    "TAX_ID": "TAXID",
    "INSURANCE_ID": "INSID",
    "ADDRESS": "ADDR",
    "CUSTOM": "CUSTOM",
}

# German-language signal tokens for the lightweight "auto" language heuristic.
#
# The original list was skewed toward formal/business-email register ("sehr
# geehrte", "betreff", "gehalt", "rechnung", "vertrag"...) and scored 0 on an
# ordinary casual German QUESTION with no business vocabulary (e.g. "Welcher
# Supermarkt kommt an den Rehbergplatz in bad kleinfeld") -> detect_language
# fell through to its "de == 0 and en == 0 -> en" default -> the ENGLISH spaCy
# model ran on German text and mislabeled the unfamiliar capitalized compound
# "Rehbergplatz" as PERSON. Broadened below to cover conversational register:
# interrogatives (reusing ner_gazetteer.INTERROGATIVES, the same closed class
# used by the PERSON-guard fix in 657a605), case-inflected articles, common
# unambiguous conjugated verbs, conjunctions/adverbs, negation, and personal
# pronouns.
#
# Deliberately EXCLUDED even though they are valid German words: "an"/"in"/
# "um"/"am" (collide with the English indefinite article / common English
# words), "hat" (collides with the English noun "hat"), "also" (collides with
# the English adverb "also"), "war" (collides with the English noun "war"),
# and - from ner_gazetteer.INTERROGATIVES itself - "was" (collides with the
# English past tense of "be": "It was a great day" scored a false German hit
# until this was caught by the corpus eval's before/after diff on an
# unrelated TAX_ID slice, see test_detect_language_excluded_english_collision_
# words_not_added). Every word below was checked individually against a
# battery of neutral English sentences (see test_scrubber.py's casual-English
# regression battery) to confirm it does not fire on ordinary English prose.
_ENGLISH_COLLISION_INTERROGATIVES = frozenset({"was"})
_GERMAN_HINTS = re.compile(
    r"\b(der|die|das|den|dem|des|und|oder|nicht|mit|für|von|bei|wird|sind|"
    r"eine?n?|einem|einer|eines|"
    r"ich|bitte|sehr|geehrte[rn]?|freundlichen|grüßen|herr|frau|sie|ihre[rn]?|"
    r"betreff|kontakt|gehalt|betrag|rechnung|vertrag|"
    r"kommt|ist|kann|soll|muss|möchte|geht|macht|gibt|wäre|könnte|würde|hätte|"
    r"dass|wenn|weil|obwohl|auch|noch|schon|doch|aber|nur|immer|hier|dort|"
    r"jetzt|dann|kein|keine|keinen|nie|mich|dich|mir|dir|uns|euch|"
    # Transliterated register: scraped web text and old exports write
    # ue/oe/ae/ss for umlauts and ß - "Ruhige Finca im Suedwesten ..." carries
    # plenty of German evidence, but the umlaut shortcut cannot see it and none
    # of the umlauted words above can match their ASCII forms, so the whole
    # page falls through to "de == 0 and en == 0 -> en" and the English model
    # invents PERSONs out of capitalised German noun phrases. Two batches,
    # every word individually vetted as not-an-English-token like the rest of
    # this list: the ASCII forms of words
    # already trusted above, plus casual calendar/quantity vocabulary that
    # umlaut-free listings and chat actually contain ("tag" is EXCLUDED - the
    # English word - only its plural forms are safe; "april"/"mai"/"august"/
    # "september"/"november" collide with English month spellings and stay
    # out).
    r"fuer|ueber|gruessen?|moechte|waere|koennte|wuerde|haette|muessen|"
    r"koennen|duerfen|grosse[rns]?|strasse|heisst|schoene?[rns]?|spaeter|"
    r"zurueck|natuerlich|"
    r"zwei|drei|vier|wochen?|monate?n?|jahren?|tagen?|frei|vor|nach|seit|"
    r"gegen|ohne|gerne|ganz|"
    r"montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|"
    r"januar|februar|maerz|juni|juli|oktober|dezember|"
    + "|".join(
        sorted(
            t.replace(" ", r"\s+")
            for t in INTERROGATIVES
            if t not in _ENGLISH_COLLISION_INTERROGATIVES
        )
    )
    + r")\b",
    re.IGNORECASE,
)
_UMLAUTS = re.compile(r"[äöüßÄÖÜ]")
# Broadened SYMMETRICALLY with _GERMAN_HINTS above (same casual-register fix,
# opposite direction): the original list was likewise formal/business-skewed, so
# a short casual ENGLISH sentence often scored 0 English hits - and once the
# German list gained words that double as English tokens ("den" the room, "Dann"
# as a name, "mir"/"Mir" the station), a 1-hit-each tie flipped such sentences to
# "de" (the tie-break favors German). The wrong-language model then MISSES real
# English names ("Kim and Dann met at noon" -> de model -> no entities -> the names
# LEAK), which for a privacy gateway is worse than a false positive. Every word
# below is common casual English and not a German word ("will" is deliberately
# absent - "ich will" - as are "war"/"was"/"hat"/"also", which are excluded on
# the German side for the mirror-image reason).
_ENGLISH_HINTS = re.compile(
    r"\b(the|and|or|not|with|for|from|please|dear|best|regards|kind|"
    r"your|invoice|contract|amount|salary|email|phone|account|"
    r"my|is|are|you|we|they|he|she|this|that|what|which|where|when|who|how|"
    r"can|could|should|would|do|does|did|have|has|had|need|needs|want|"
    r"get|meet|met|know|think|about|there|here|just|now|today|tomorrow|"
    r"to|into|of|at|on)\b",
    re.IGNORECASE,
)


#: When an umlaut stops deciding the language: the English function words a
#: text needs, and how many times they must outnumber its umlauts and its
#: German function words. English judgments that name a German or Turkish
#: judge: 122 to 553 such words, at most 19 umlauts, at most one German word.
#: A short English sentence with one German name stays German, and so does
#: English text with a German sentence in it, whose names the English model
#: would miss.
_ENGLISH_PROSE_MIN_HINTS = 20
_ENGLISH_PER_UMLAUT = 5
_ENGLISH_PER_GERMAN_HINT = 20

#: QUON's own placeholders as they stand in a text that was scrubbed before:
#: "[PERSON]", "[BETRAG]", "[PERSON_2]".
_PLACEHOLDER_RE = re.compile(
    r"\[(?:"
    + "|".join(
        sorted(
            {re.escape(p.strip("[]")) for p in PLACEHOLDERS.values()}
            | {re.escape(label) for label in INDEXED_LABELS.values()}
            | {"PII"},
            key=len,
            reverse=True,
        )
    )
    + r")(?:_\d+)?\]"
)


def placeholder_for(entity_type: str, style: str) -> str:
    if style == "generic":
        return _GENERIC_PLACEHOLDER
    return PLACEHOLDERS.get(entity_type, _GENERIC_PLACEHOLDER)


def detect_language(text: str, hint: str | None = None) -> str:
    """Cheap heuristic used only when ``options.language == "auto"``.

    ``hint`` (the client's UI/browser language, see ScrubOptions.language_hint)
    breaks only the zero-evidence tie: bare noun queries ("Milchreis Rezept",
    "Airfryer Blumenkohl") contain no hint word in either language, and a
    hardcoded "en" default routes such German queries through the English spaCy
    model - the single biggest real-world PERSON-FP class (36% of FP-affected
    prompts in a review of real chat history, 35/36 of which vanish under the
    correct model). Whenever the text itself carries any signal (umlauts or
    hint-word hits), the hint is ignored entirely.
    """
    umlauts = len(_UMLAUTS.findall(text))
    en = len(_ENGLISH_HINTS.findall(text))
    if umlauts and en < _ENGLISH_PROSE_MIN_HINTS:
        return "de"
    de = len(_GERMAN_HINTS.findall(text))
    if umlauts:
        # An umlaut settles it, unless the text is English prose that names
        # someone: a judgment with "Ms Brühl" at the bar has hundreds of
        # English function words and no German one. Routed to the German
        # tagger, "he" and "the applicant" come back as proper nouns and every
        # grammar guard on PERSON lets them through.
        english_prose = en >= _ENGLISH_PER_UMLAUT * umlauts and en >= _ENGLISH_PER_GERMAN_HINT * de
        return "en" if english_prose else "de"
    if de == 0 and en == 0:
        # Neutral / non-prose input: trust the client's locale if given.
        return hint if hint in ("de", "en") else "en"
    return "de" if de >= en else "en"


def _dedup_key(entity_type: str, value: str) -> str:
    """Normalized key so the same entity printed in different surface forms
    collapses to one placeholder.

    Only the KEY is normalized. :func:`_merge` keeps every spelling that shares
    a key, and :func:`pseudonymize` places each one under the key's placeholder,
    because placement looks a value up by its exact text. Distinct entities
    always differ in their significant characters, so this can only ever merge
    true duplicates - it never conflates two different values.

    Motivating case: an IBAN printed spaced (``DE89 3704 ...``) by one detector and
    unspaced (``DE89370400...``) by another would otherwise get ``[IBAN_1]`` and
    ``[IBAN_2]`` for the *same* account, misleading the model into treating them
    as two accounts.
    """
    v = value.strip().lower()
    if entity_type == "IBAN":
        # Blanks and hyphens between the groups are cosmetic.
        return _IBAN_SEPARATOR_RE.sub("", v)
    if entity_type == "INSURANCE_ID":
        # Blanks between the groups of a KVNR or a pension insurance number
        # ("13 020587 M 518") are cosmetic; a hyphen in a labelled number is not.
        return "".join(v.split())
    if entity_type == "PHONE":
        # Drop cosmetic separators (spaces, hyphens, slashes, parens, dots);
        # keep digits, letters and a leading +. National and international forms
        # of one number still differ, and so do "0800 FLOWERS" and "0800 PIZZA":
        # spellings of one key share a placeholder, and the answer brings back
        # one of them.
        return re.sub(r"[^\w+]|_", "", v)
    return v


def _merge(primary: list[dict], secondary: list[dict]) -> list[dict]:
    """Merge two ``{type, value, score}`` lists of detections.

    Entries whose (type, :func:`_dedup_key`) agree are one entity. Its
    highest-scoring entry comes first and its other spellings follow, because
    placement searches by exact value: a spelling left out here stays readable
    ("0170 1234567" redacted, "01701234567" beside it not). Repeats of one
    spelling, case aside, collapse to the higher-scoring entry.
    """
    groups: dict[tuple[str, str], dict[str, dict]] = {}
    for item in (*primary, *secondary):
        key = (item["type"], _dedup_key(item["type"], item["value"]))
        spellings = groups.setdefault(key, {})
        spelling = item["value"].strip().lower()
        existing = spellings.get(spelling)
        if existing is None or _score(item) > _score(existing):
            spellings[spelling] = item
    merged: list[dict] = []
    for spellings in groups.values():
        entries = list(spellings.values())
        best = max(entries, key=_score)  # the first of equals
        merged.append(best)
        merged.extend(e for e in entries if e is not best)
    return merged


def _score(item: dict) -> float:
    return float(item.get("score", 0))


def _normalize_value(value: str) -> str:
    value = value.strip()
    # Strip a single layer of wrapping quotes the model sometimes adds.
    if len(value) >= 2 and value[0] in "\"'`" and value[-1] == value[0]:
        value = value[1:-1].strip()
    return value


# E-mail addresses as the safety net reads them: a scanner may put blanks
# around the "@" and the dots ("info@firma. de"), and then the TLD has to be
# lowercase, or "a@b. Termin" would end in a TLD.
#: An e-mail value that ends in a top-level domain.
_ENDS_IN_TLD_RE = re.compile(r"@[^@\n]*\.[^\S\n]*[^\W\d_]{2,}\Z")
#: The domain of an e-mail address, from its "@" to the end of its TLD.
_ADDRESS_DOMAIN_RE = re.compile(
    r"@[^\S\n]*[\w-]+(?:[^\S\n]*\.[^\S\n]*[\w-]+)*[^\S\n]*\.[^\S\n]*([^\W\d_]{2,})"
)
_SPACED_TLD_RE = re.compile(r"[a-z]{2,24}")
_BLANK_RE = re.compile(r"\s")
#: The longest e-mail address there is (RFC 5321).
_EMAIL_LOOKBACK = 254
_WORD_CHAR_RE = re.compile(r"\w")
#: Where an address may end: before no letter, before a capital that follows a
#: lowercase letter, or before a capitalised word that follows a capital.
#: Case-sensitive inside a case-insensitive pattern.
_TLD_END = (
    r"(?:(?![^\W\d])|(?-i:(?<=[a-z])(?=[A-ZÄÖÜ]))|(?-i:(?<=[A-Z])(?=[A-ZÄÖÜ][a-zäöüß])))"
)
#: The same three places, seen from the value's first character, one position on.
_OUTSIDE_A_WORD = r"(?<!\w(?s:.))"
_AT_A_CASE_CHANGE = (
    rf"(?:{_OUTSIDE_A_WORD}|(?-i:(?<=[a-z][A-ZÄÖÜ]))|(?-i:(?<=[A-Z][A-ZÄÖÜ])(?=[a-zäöüß])))"
)


def _with_start_boundary(value: str, case_change: bool) -> str:
    """The escaped value, allowed to start only outside a word, or with
    ``case_change`` also where an address may end.

    The boundary is a lookbehind behind the value's first character, not in
    front of it: there the search would test it at every position of the text,
    and most of them follow a letter. Behind the whole value it would match the
    whole value first at every candidate, the square of the length on a run.
    """
    boundary = _AT_A_CASE_CHANGE if case_change else _OUTSIDE_A_WORD
    return re.escape(value[0]) + boundary + re.escape(value[1:])


def _address_ends_at(text: str, at: int) -> bool:
    """True if an e-mail address ends with its TLD right in front of ``at``.

    A domain holds no "@", so the last one in front of ``at`` is the only one
    that can open it.
    """
    sign = text.rfind("@", max(0, at - _EMAIL_LOOKBACK), at)
    if sign < 0:
        return False
    m = _ADDRESS_DOMAIN_RE.fullmatch(text, sign, at)
    if m is None:
        return False
    return not _BLANK_RE.search(m.group(0)) or _SPACED_TLD_RE.fullmatch(m.group(1)) is not None


def find_spans(text: str, value: str) -> list[tuple[int, int]]:
    """All case-insensitive occurrences of ``value`` in ``text``.

    Word boundaries are required only where ``value`` begins/ends with a word
    character, so emails, IBANs and ``+49...`` phone numbers still match while
    ``Marco`` does not match inside ``marco_abenteuer``.

    One exception: an e-mail address ends at its TLD. Text extraction glues the
    next field onto an address without a space ("max@example.org01701234567",
    "info@talbach.deTelefon"). So an address may be followed directly by a digit,
    by a capital after a lowercase letter, or by a capitalised word after a
    capital, and a value may stand directly behind an address where it starts
    the same way. Mirrored in ``src/lib/redactSpans.ts``.
    """
    value = _normalize_value(value)
    if not value:
        return []

    pattern = re.escape(value)
    # Without an "@" in the text no address ends anywhere, and a value never
    # stands glued behind one.
    behind_an_address = value[0].isalnum() and "@" in text
    if value[0].isalnum() or value[0] == "_":
        if not behind_an_address:
            pattern = _with_start_boundary(value, case_change=False)
        elif re.match(r"\d", value) is None:
            pattern = _with_start_boundary(value, case_change=value[0].isalpha())
    if value[-1].isalnum() or value[-1] == "_":
        pattern += _TLD_END if _ENDS_IN_TLD_RE.search(value) else r"(?!\w)"

    try:
        regex = re.compile(pattern, re.IGNORECASE | re.UNICODE)
    except re.error:
        return []
    if not behind_an_address:
        return [(m.start(), m.end()) for m in regex.finditer(text)]

    # Behind a word character, an occurrence counts only where an address ends,
    # which the pattern cannot see. A rejected occurrence moves the search on by
    # one character, as the pattern would have: an occurrence that starts inside
    # it may still be valid.
    spans: list[tuple[int, int]] = []
    at = 0
    while True:
        for m in regex.finditer(text, at):
            start = m.start()
            if start and _WORD_CHAR_RE.match(text, start - 1) and not _address_ends_at(text, start):
                at = start + 1
                break
            spans.append((start, m.end()))
        else:
            return spans


def _whole_word_pattern(value: str) -> str:
    """``value`` as a pattern that does not match inside a longer word."""
    pattern = re.escape(value)
    if value[0].isalnum() or value[0] == "_":
        pattern = r"(?<!\w)" + pattern
    if value[-1].isalnum() or value[-1] == "_":
        pattern = pattern + r"(?!\w)"
    return pattern


def _outside_placeholders(text: str, spans: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """The spans that do not lie inside a placeholder already in the text.

    A placeholder holds no personal data, and a replacement inside it leaves
    "[[PERSON]]", which the client can no longer map back.
    """
    if not spans or "[" not in text:
        return spans
    holes = [(m.start(), m.end()) for m in _PLACEHOLDER_RE.finditer(text)]
    if not holes:
        return spans
    starts = [a for a, _ in holes]
    kept = []
    for s, e in spans:
        i = bisect.bisect_right(starts, s) - 1
        if i >= 0 and e <= holes[i][1]:
            continue
        kept.append((s, e))
    return kept


def pseudonymize(
    text: str,
    detected: list[dict],
    options: ScrubOptions,
) -> tuple[str, list[Entity]]:
    """Replace every located entity occurrence and build the entity report.

    ``detected`` is a list of ``{type, value, score}`` dicts. Returns the
    scrubbed text and a de-duplicated list of :class:`Entity` records.
    """
    results: list[RecognizerResult] = []
    operators: dict[str, OperatorConfig] = {}
    report: dict[tuple[str, str], Entity] = {}
    style = options.placeholder_style
    label_counter: dict[str, int] = {}
    # (type, dedup key) -> (placeholder, presidio entity_type used as op key).
    # Every spelling of one entity shares the placeholder and the report entry:
    # the client maps a placeholder to one value, for re-hydration and when it
    # joins the pieces of a chunked scrub.
    assigned: dict[tuple[str, str], tuple[str, str]] = {}

    for item in detected:
        etype = item["type"]
        value = _normalize_value(item["value"])
        if not value:
            continue
        spans = _outside_placeholders(text, find_spans(text, value))
        if not spans:
            continue

        # 0.8 was llm_default_confidence; the field outlived the tier because
        # it was never about the LLM - it is the score a detection gets when
        # its source did not provide one.
        score = float(item.get("score", 0.8))
        key = (etype, _dedup_key(etype, value))

        if key not in assigned:
            if style == "indexed":
                # Each distinct value gets its own numbered placeholder + operator.
                label = INDEXED_LABELS.get(etype, "PII")
                label_counter[label] = label_counter.get(label, 0) + 1
                placeholder = f"[{label}_{label_counter[label]}]"
                op_type = f"{label}_{label_counter[label]}"
            elif style == "generic":
                placeholder, op_type = _GENERIC_PLACEHOLDER, "PII"
            else:  # typed
                placeholder = PLACEHOLDERS.get(etype, _GENERIC_PLACEHOLDER)
                op_type = etype
            assigned[key] = (placeholder, op_type)
            operators.setdefault(op_type, OperatorConfig("replace", {"new_value": placeholder}))

        placeholder, op_type = assigned[key]
        for start, end in spans:
            results.append(RecognizerResult(entity_type=op_type, start=start, end=end, score=score))

        entry = report.get(key)
        if entry is None:
            report[key] = Entity(
                type=etype,
                value=value,
                placeholder=placeholder,
                confidence=round(score, 2),
            )
        elif value.lower() not in {v.lower() for v in (entry.value, *entry.spellings)}:
            entry.spellings.append(value)

    entities = list(report.values())
    if not results:
        return text, entities

    operators.setdefault("DEFAULT", OperatorConfig("replace", {"new_value": _GENERIC_PLACEHOLDER}))
    anonymized = AnonymizerEngine().anonymize(text=text, analyzer_results=results, operators=operators)
    return anonymized.text, entities


# A DATE value that is actually a relative duration / time-span ("3 Wochen",
# "für 2 Tage", "over 6 months") - not PII. Concrete calendar dates have
# separators or month names and do not match (no bare number+unit shape).
_DURATION_RE = re.compile(
    r"^(?:für|fuer|über|ueber|seit|in|ab|ca\.?|rund|etwa|for|over|about|within)?\s*"
    r"\d+\s*"
    r"(?:tag|tage|tagen|woche|wochen|monat|monate|monaten|jahr|jahre|jahren|"
    r"stunde|stunden|minute|minuten|sekunde|sekunden|"
    r"days?|weeks?|months?|years?|hours?|minutes?)\b\.?$",
    re.IGNORECASE,
)


def _is_relative_duration(value: str) -> bool:
    """True if a DATE value is a relative duration/time-span rather than a date."""
    return bool(_DURATION_RE.match(value.strip()))


# --- LLM CREDENTIAL / PIN / INTERNAL_URL sanity gates ----------------------
# Unlike PERSON/EMAIL above, these three entity types have no NER or regex
# safety-net source at all (fallback.py only covers EMAIL/PHONE/IBAN/BETRAG) - 
# they are LLM-only, so there is no NER-side guard to reuse; the gate has to
# live here, applied to whatever the LLM proposes, mirroring the EMAIL "@"
# check and the PERSON ner._keep_person reuse above.
#
# QUON's own technical documentation (env-var names, architecture notes),
# pasted back into the scrubber, produced
# CREDENTIAL "OPENROUTER_API_KEY", "QUON_SERVER_SECRET", "COOKIE_SECURE" (bare
# identifier NAMES with no value attached), CREDENTIAL/PIN on phrases that
# merely NAME a secret concept ("OpenRouter API key", "Master Key in memory",
# "recovery phrase"), and INTERNAL_URL on localhost URLs, bare path fragments
# ("/api", "/sync") and even a model id ("gemma-3-12b-it") that isn't URL-
# shaped at all. A secret/URL detector must require actual value/host context,
# not just the label of one - do not weaken this to also drop a real
# `KEY=value`/`KEY: value` pair or a real internal hostname.

# A bare SCREAMING_SNAKE_CASE identifier ("OPENROUTER_API_KEY") - the NAME of
# a secret, not a secret. A real `KEY=value`/`KEY: value` pair contains a "="
# or ":" and does not fullmatch this (kept), and a real all-caps credential
# Value (AWS-style "AKIA...", no underscore) does not fullmatch either.
_BARE_IDENTIFIER_RE = re.compile(r"^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$")

# Phrases that name the CONCEPT of a credential/secret rather than being one.
# Matched only against the whole value (case-insensitive) - an actual value
# that happens to start with one of these words ("recovery phrase: apple
# river tiger ...") is a longer string and does not match, so a real secret
# glued to its label is unaffected; only the bare label itself is dropped.
_CREDENTIAL_LABEL_TERMS = frozenset(
    {
        "api key", "openrouter api key", "master key", "master key in memory",
        "master-key-derived key", "secret key", "system credentials",
        "credentials", "credential", "ssh key", "license key",
        "provisioning key", "access token", "recovery key", "username",
    }
)
_PIN_LABEL_TERMS = frozenset(
    {
        "recovery phrase", "seed phrase", "pin", "passwort", "password",
        "geheimnis", "access code", "dial-in code", "master key",
    }
)


def _is_bare_credential_identifier(value: str) -> bool:
    return bool(_BARE_IDENTIFIER_RE.match(value.strip()))


def _is_credential_label(value: str) -> bool:
    return value.strip().lower() in _CREDENTIAL_LABEL_TERMS


def _is_bare_concept_word(value: str) -> bool:
    """A single word with no digit - the NAME of a secret, not one.

    Shape rule, not vocabulary: GLiNER labelled "Schlüssel" (German for "key") a
    PIN at 0.78 in a notarial contract that was discussing handing over the house
    keys. The same shape covers "Passwort", "Zugang", "Code" and every word
    German can compound into one, which a term list cannot.

    A real PIN carries digits; a real recovery phrase is several words. Neither
    is a lone digitless noun. Unmarked single-word secrets are out of scope
    anyway (see expectations.Policy), so this cannot drop something the product
    promises to catch.
    """
    v = value.strip()
    return " " not in v and not any(ch.isdigit() for ch in v)


def _is_pin_label(value: str) -> bool:
    return value.strip().lower() in _PIN_LABEL_TERMS


# Loopback/dev-infra hosts - generic to every machine, not identifying or
# internal-specific, so excluded even when otherwise URL-shaped. Deliberately
# Not extended to RFC1918 ranges (192.168.x, 10.x): those DO identify a
# specific internal network and stay in scope.
_LOOPBACK_HOSTS = frozenset({"localhost", "0.0.0.0", "::1"})
_URL_WITH_SCHEME_RE = re.compile(
    r"^[a-z][a-z0-9+.\-]*://([^/:\s]+)(?::\d+)?(?:/.*)?$", re.IGNORECASE
)
_HOST_PORT_RE = re.compile(r"^([^/:\s]+):(\d+)(?:/.*)?$")


# Types whose whole point is to BE an identifier. Measured on 38 real documents,
# every false positive in these types was the label of an identifier
# rather than one - "Personalausweisnummer:" with the field left blank, "Steuer ID",
# a bare "NLN", the German words "Fahrzeugversicherer" and "Kfz-steuer" - plus two
# neighbouring classes that are never identifiers either: VAT RATES ("19% MwSt.",
# "101 19,00 %") and STATUTE CITATIONS ("§ 22 EStG", "§13 StBVV").
#
# This is the same principle already written into the credential gate - a detector
# must require a value, not the label of one - applied to the identifier family.
# It is deliberately a shape rule, not a word list: an identifier without a single
# digit is essentially never real, whereas a vocabulary of German label words would
# be fitted to whichever documents happened to be read.
#
# CREDENTIAL is excluded on purpose: real passwords need not contain a digit, and
# dropping one would leak a secret. Wrong direction for a privacy gateway.
# PIN is deliberately not here: a recovery/seed phrase is a real PIN-type secret
# made only of words ("apple river tiger ..."), and requiring a digit would drop it - 
# leaking the secret. Caught by test_llm_pin_with_real_phrase_value_still_redacts.
_IDENTIFIER_TYPES = frozenset({"OTHER", "TAX_ID", "INSURANCE_ID", "ROUTING"})


def _is_identifier_shaped(value: str) -> bool:
    v = value.strip()
    if "%" in v:          # a rate, not an identifier
        return False
    if "\u00a7" in v:         # a statute citation ("§ 22 EStG")
        return False
    return any(c.isdigit() for c in v)


# --- structural preconditions per type ---------------------------------------
# Not heuristics: DEFINITIONS. An EMAIL without an "@" is not an email under any
# reading, and a claim that fails its own type's definition is the WORD FOR the
# thing, not the thing. Measured on AI4Privacy: "Zugangscode" as CREDENTIAL,
# "secret code" as PIN, "Geburtsdatum" as DATE, "new email address" as EMAIL,
# and a blank form field "____________" as an IBAN.
#
# Deliberately not checksums. IBAN mod-97 and Luhn would catch more, but they
# fail closed on OCR-damaged real values - and an IBAN the scanner mangled is
# still an IBAN that must not leak. Structure, not arithmetic.
_IBAN_SHAPE_RE = re.compile(r"^[A-Za-z]{2}[0-9]{2}[A-Za-z0-9 ]{6,}$")
# Two more shapes the net emits: an IBAN with a masked part, which keeps some
# digits, and a German IBAN body whose "DE" stands elsewhere in the layout.
_MASKED_IBAN_SHAPE_RE = re.compile(r"^[A-Za-z]{2}[0-9*•]{2}[A-Za-z0-9 *•]{6,}$")
_IBAN_BODY_SHAPE_RE = re.compile(r"^\d{2}(?: ?\d){18}$")
# The net's recogniser accepts a blank or a hyphen between the groups, so the
# shape has to accept what the net emits.
_IBAN_SEPARATOR_RE = re.compile(r"[\s\-]")


def _iban_shaped(value: str) -> bool:
    v = _IBAN_SEPARATOR_RE.sub(" ", value.strip())
    if _IBAN_SHAPE_RE.match(v) or _IBAN_BODY_SHAPE_RE.match(v):
        return True
    return ("*" in v or "•" in v) and _has_digits(v, 4) and bool(_MASKED_IBAN_SHAPE_RE.match(v))


def _has_digits(value: str, n: int = 1) -> bool:
    return sum(ch.isdigit() for ch in value) >= n


def _email_shaped(value: str) -> bool:
    v = value.strip()
    at = v.rfind("@")
    return 0 < at < len(v) - 1 and "." in v[at + 1:]


def _date_shaped(value: str) -> bool:
    """A digit, or a month name. Spelled dates carry no digit at all."""
    v = value.lower()
    return _has_digits(value) or any(m in v for m in fallback.month_words())


# type -> the minimum structure a value of that type must have. A type absent
# from this map is unconstrained (PERSON and ADDRESS have their own guards,
# which are grammatical rather than structural).
_TYPE_PRECONDITION = {
    "EMAIL": _email_shaped,
    "IBAN": _iban_shaped,
    "PHONE": lambda v: _has_digits(v, 3),
    "DATE": _date_shaped,
    "PIN": lambda v: not _is_concept_label(v),
    "TAX_ID": _is_identifier_shaped,
    "INSURANCE_ID": _is_identifier_shaped,
    # A routing number is 8 digits (German BLZ) or 9 (US ABA). "port 465",
    # "8080" and ":8000" were all shipping as ROUTING - measured on the
    # project's own README and a real SMTP-config document - and a 3-4 digit
    # routing number is not a stricter-threshold case, it is IMPOSSIBLE.
    "ROUTING": lambda v: sum(ch.isdigit() for ch in v) >= 8,
    "OTHER": _is_identifier_shaped,
    # A credential is a secret or the WORD for one. "Zugangscode", "Passwort",
    # "Schlüssel" are the latter, and no term list keeps up with what German can
    # compound - so the shape decides, exactly as _is_bare_concept_word does for
    # the GLiNER path. Applied here it covers every detector, not just that one.
    "CREDENTIAL": lambda v: not _is_concept_label(v),
}


def _is_concept_label(value: str) -> bool:
    """A digitless short phrase - the label of a secret, not a secret.

    `_is_bare_concept_word` covers the single-word case ("Schlüssel",
    "Zugangscode"). The benchmark surfaced the two-word one: "secret code"
    redacted as a PIN. Extending from one word to three closes that without
    touching the case a digit rule would have broken - 

        "apple river tiger mirror ocean velvet"

    is a real recovery phrase with no digit anywhere in it, and the backend
    suite caught a first version of this rule leaking exactly that. A
    passphrase is long by construction; a label for one is not.
    """
    v = value.strip()
    return not any(ch.isdigit() for ch in v) and len(v.split()) <= 3


def _drop_structurally_impossible(dets: list[dict]) -> list[dict]:
    """Drop claims whose value cannot be an instance of their own type."""
    kept = []
    for d in dets:
        check = _TYPE_PRECONDITION.get(d.get("type"))
        if check is None or check(d.get("value", "")):
            kept.append(d)
    return kept


def _drop_label_only_identifiers(dets: list[dict]) -> list[dict]:
    """Drop identifier-typed claims that carry no identifier."""
    return [
        d
        for d in dets
        if d.get("type") not in _IDENTIFIER_TYPES
        or _is_identifier_shaped(d.get("value", ""))
    ]


# PDF text extraction routinely breaks an umlaut into base letter + a separate
# diaeresis character, so "Dünenwald" arrives as "Du¨nenwald". Every detector then
# sees a word that matches no letter class and no learned token: measured on a real
# booking form, GLiNER scored the address 0.64 when clean and only 0.51 when
# broken, fragmenting the span in the middle of the street name.
#
# Two encodings occur and only one is repaired by NFC:
#   U+0308 COMBINING DIAERESIS - NFC joins it to the base letter.
#   U+00A8 SPACING DIAERESIS   - a standalone character; NFC leaves it alone,
#                                so it is converted to the combining form first.
# Repairing the INPUT (rather than teaching each rule about the artifact) fixes
# spaCy, GLiNER, Presidio and the regex net at once, and the scrubbed output is
# returned in the repaired form - which is what the user meant to write anyway.
_SPACING_ACCENT_RE = re.compile("([a-zA-Z])\u00a8")


def _repair_extraction_artifacts(text: str) -> str:
    repaired = _SPACING_ACCENT_RE.sub(lambda m: m.group(1) + "\u0308", text)
    return unicodedata.normalize("NFC", repaired)


def _drop_concept_only_secrets(dets: list[dict]) -> list[dict]:
    """Apply the CREDENTIAL/PIN/INTERNAL_URL sanity gates to any detector's output.

    The gates were written for the LLM tier, but nothing about them is
    LLM-specific: "a secret detector must require actual value context, not just
    the label of one" is a property of the claim, not of who made it. GLiNER
    reintroduced the very FP class documented above through a different door - 
    asked about "api key" it labels the env-var NAME "OPENROUTER_API_KEY", which
    protects nothing and destroys the sentence. Same gate, same reason.
    """
    return [
        d
        for d in dets
        if (
            d.get("type") not in ("CREDENTIAL", "PIN", "INTERNAL_URL")
            or (
                d.get("type") == "CREDENTIAL"
                and not (
                    _is_bare_credential_identifier(d.get("value", ""))
                    or _is_credential_label(d.get("value", ""))
                )
            )
            or (
                d.get("type") == "PIN"
                and not _is_pin_label(d.get("value", ""))
                and not _is_bare_concept_word(d.get("value", ""))
            )
            or (
                d.get("type") == "INTERNAL_URL"
                and _looks_like_internal_url(d.get("value", ""))
            )
        )
    ]


def _looks_like_internal_url(value: str) -> bool:
    """True only for an actual internal URL: a scheme+host, or a bare
    host:port. A path fragment with no host ("/api", "/sync", "/api/v1/keys")
    or a scheme-less, slash-less token ("gemma-3-12b-it", a model id) is
    dropped - neither identifies an internal system on its own. Loopback
    hosts are excluded even when otherwise URL-shaped (see _LOOPBACK_HOSTS)."""
    v = value.strip()
    match = _URL_WITH_SCHEME_RE.match(v) or _HOST_PORT_RE.match(v)
    if not match:
        return False
    host = match.group(1).lower()
    if host in _LOOPBACK_HOSTS or host.startswith("127."):
        return False
    return True


def _detect_always_redact(text: str, terms: list[str]) -> list[dict]:
    """Deterministically detect the user's "always redact" terms in ``text``.

    Each term that actually occurs in the text becomes a CUSTOM entity with the
    top score (1.0), so it survives merging and is always redacted. Matching is
    case-insensitive and word-boundary-aware (handled later by ``find_spans``);
    terms that do not occur are skipped so they never appear in the entity report.
    """
    detected: list[dict] = []
    seen: set[str] = set()
    for term in terms:
        term = term.strip()
        if not term:
            continue
        key = term.lower()
        if key in seen:
            continue
        seen.add(key)
        if not find_spans(text, term):
            continue
        detected.append({"type": "CUSTOM", "value": term, "score": 1.0})
    return detected


def _apply_never_redact(detected: list[dict], terms: list[str]) -> list[dict]:
    """Drop detections whose value is on the user's allow-list (case-insensitive,
    whole-value match). Suppresses false positives from any detector - e.g. an
    ingredient "Xantan" the LLM or NER mistook for a name.

    CUSTOM is exempt. A CUSTOM detection is the user's own `always_redact`
    entry, so dropping it here would let the allow-list silently cancel an
    explicit "always redact this" - a fail-OPEN, and the user cannot see it
    happen. The `disabled_types` block below already treats CUSTOM as a hard
    override for exactly this reason; this function simply did not, so a value
    present on both lists lost. Between two contradictory instructions from the
    same user, redacting is the safe reading.
"""
    allow = {t.strip().lower() for t in terms if t.strip()}
    if not allow:
        return detected
    allowed_ibans = {_dedup_key("IBAN", t) for t in allow}
    return [
        d
        for d in detected
        if d.get("type") == "CUSTOM"
        or not (
            d.get("value", "").strip().lower() in allow
            or _completes_an_allowed_iban(d, allowed_ibans)
        )
    ]


def _completes_an_allowed_iban(d: dict, allowed_ibans: set[str]) -> bool:
    """Whether ``d`` is the twenty digits of a German IBAN on the allow-list.

    The net reports the digits alone where "DE" stands apart from them ("DE 89
    3704 ...", or in another column). No entry on the list can name that
    value: the user enters the IBAN, so the digits follow its entry.
    """
    if d.get("type") != "IBAN":
        return False
    digits = _dedup_key("IBAN", d.get("value", ""))
    return len(digits) == 20 and digits.isdigit() and "de" + digits in allowed_ibans


# A value can appear many times; 32 is far past the point where more occurrences
# change a verdict, and it keeps a pathological document from turning a guard
# into a quadratic scan.
_MAX_OCCURRENCES = 32


def _occurrences(text: str, value: str, limit: int = _MAX_OCCURRENCES) -> list[int]:
    """Start offsets of ``value`` in ``text`` as written, capped at ``limit``.

    Whole words, like find_spans: a guard that judges "he" at every "the" and
    "when" is judging other words.
    """
    if not value:
        return []
    out: list[int] = []
    try:
        for m in re.finditer(_whole_word_pattern(value), text):
            out.append(m.start())
            if len(out) >= limit:
                break
    except re.error:
        return []
    return out


def _bare_streets_of_addresses(text: str, dets: list[dict]) -> list[dict]:
    """ADDRESS claims for a street that is also written without its number.

    "Ich wohne am Rehbergplatz. Die Adresse ist Rehbergplatz 4." - the full
    address is found, and every detector reads the bare mention as part of the
    same place and leaves it alone. The street of a detected address is known
    to be an address in this text, so its bare mentions are redacted too.
    """
    addresses = [d.get("value", "") for d in dets if d.get("type") == "ADDRESS"]
    have = {a.lower() for a in addresses}
    # What is left once every detected address is taken out of the text.
    rest = text
    for a in sorted(addresses, key=len, reverse=True):
        if a:
            rest = rest.replace(a, "\n")
    out: list[dict] = []
    for a in addresses:
        street = fallback.street_of_address(a)
        if not street or street.lower() in have:
            continue
        if re.search(rf"(?<!\w){re.escape(street)}(?!\w)", rest):
            have.add(street.lower())
            out.append({"type": "ADDRESS", "value": street, "score": 1.0})
    return out


# Spellings of one number, per type: the characters _dedup_key ignores, the
# gaps a spelling may have between two characters (a subset of those, so a
# spelling found shares the key and the placeholder of the number it was found
# from), and the keys worth a search. Only an IBAN is read across a line break:
# a phone or an insurance number there is more often two table cells.
_SPELLING_IGNORED = {
    "IBAN": re.compile(r"[\s\-]"),
    "INSURANCE_ID": re.compile(r"\s"),
    "PHONE": re.compile(r"[^\w+]|_"),
}
_SPELLING_GAP = {
    "IBAN": re.compile(r"[\s\-]{1,3}"),
    "INSURANCE_ID": re.compile(r"[^\S\n]{1,3}"),
    "PHONE": re.compile(r"(?:[^\S\n]|[\-./()]){1,3}"),
}
_SPELLING_KEY = {
    "IBAN": re.compile(r"[a-z]{2}\d{2}[a-z0-9]{11,30}"),
    "INSURANCE_ID": re.compile(r"(?=[^\d]*\d)[a-z0-9\-]{8,}"),
    # Letters in a phone claim are a label ("Tel."), not part of the number;
    # nine digits keep a local number out of the digits of an amount.
    "PHONE": re.compile(r"\+?\d{9,}"),
}
# Places one key is checked at, and numbers searched per type: one search
# reads the whole text, so a text with many numbers must not search for all
# of them. Past either limit a spelling is placed only as it was detected.
_MAX_SPELLING_CHECKS = 256
_MAX_SPELLING_KEYS = 64
# The digits of a phone number can be read out of a date and a time beside it.
_DOTTED_DATE_RE = re.compile(r"(?<!\d)\d{1,2}\.\d{1,2}\.\d{2,4}(?!\d)")


def _without_ignored(text: str, ignored: re.Pattern) -> tuple[str, list[int]]:
    """``text`` lowercased without the ignored characters, and where each kept one stood."""
    where = [i for i, ch in enumerate(text) if not ignored.match(ch)]
    # Per character: lowercasing a whole string can change its length ("İ").
    flat = "".join(low if len(low := text[i].lower()) == 1 else text[i] for i in where)
    return flat, where


def _other_spellings_of_numbers(text: str, dets: list[dict]) -> list[dict]:
    """Claims for the spellings of a detected number that no detector reported.

    "13 020587 M 518" detected and "13020587M518" two lines below: the same
    number, and placement searches by exact value, so the second stays
    readable. A spelling is the same characters with other blanks or
    separators between them, no more gaps than every other character, and
    nothing that belongs to a word or a longer number on either side.
    """
    keys: dict[str, dict[str, dict]] = {}
    have: set[tuple[str, str]] = set()
    for d in dets:
        etype = d.get("type")
        if etype not in _SPELLING_KEY:
            continue
        value = d.get("value", "")
        have.add((etype, value.strip().lower()))
        key = _dedup_key(etype, value)
        by_key = keys.setdefault(etype, {})
        if len(by_key) < _MAX_SPELLING_KEYS and _SPELLING_KEY[etype].fullmatch(key):
            by_key.setdefault(key, d)
    out: list[dict] = []
    for etype, by_key in keys.items():
        if not by_key:
            continue
        flat, where = _without_ignored(text, _SPELLING_IGNORED[etype])
        gap = _SPELLING_GAP[etype]
        for key, source in by_key.items():
            at = flat.find(key)
            checks = 0
            while at >= 0 and checks < _MAX_SPELLING_CHECKS:
                checks += 1
                last = at + len(key) - 1
                start, end = where[at], where[last] + 1
                gaps = [k for k in range(at, last) if where[k + 1] != where[k] + 1]
                value = text[start:end]
                if (
                    2 * len(gaps) <= len(key)
                    and not _part_of_a_longer_token(text, start, end)
                    and all(gap.fullmatch(text, where[k] + 1, where[k + 1]) for k in gaps)
                    and not (etype == "PHONE" and _DOTTED_DATE_RE.search(value))
                    and (etype, value.lower()) not in have
                ):
                    have.add((etype, value.lower()))
                    out.append({"type": etype, "value": value, "score": source.get("score", 0.8)})
                at = flat.find(key, at + 1)
    return out


def _part_of_a_longer_token(text: str, start: int, end: int) -> bool:
    """A letter, digit, "_" or "+" at either end, or a separator and a digit
    ("030-1234567-00", "1.234.567,00"): the match is the middle of something."""
    before = text[start - 1] if start else ""
    after = text[end] if end < len(text) else ""
    if any(ch.isalnum() or ch in "_+" for ch in (before, after) if ch):
        return True
    if start >= 2 and before in "-./," and text[start - 2].isdigit():
        return True
    return end + 1 < len(text) and after in "-./," and text[end + 1].isdigit()


async def _street_names_among_places(
    text: str, dets: list[dict], spans: list[dict], verdicts: dict[str, bool | None]
) -> list[dict]:
    """ADDRESS claims for the "place" spans that are street names.

    GLiNER answers "address" for "wohnt in der Poststraße" and "place" for
    "wohnt am Rehbergplatz"; "place" is a contrast label and never emitted, so
    the second shape stayed readable. A street ending alone cannot decide it:
    "Parkplatz" and "Bahnhof" carry one too and score just as high as places.
    The second query in gliner_detect.street_name_keep can.

    ``verdicts`` collects each answer by lowercased value so the cross-check
    does not ask again. The number of candidates per request is capped: every
    one costs model calls, and a text made of street-shaped words would
    otherwise buy seconds of CPU. Candidates past the cap are not promoted.
    """
    import gliner_detect

    out: list[dict] = []
    seen: set[str] = set()
    for sp in spans:
        if sp.get("label") != "place":
            continue
        value = sp.get("text", "").strip()
        low = value.lower()
        if not value or low in seen or not fallback.looks_like_street_name(value):
            continue
        seen.add(low)
        # A name is capitalised throughout ("Rehbergplatz", "Alter Markt"); a
        # span with a lowercase word is a noun phrase that happens to contain
        # a street ending ("Der Gehweg vor dem Haus").
        if any(tok[:1].islower() for tok in value.split()):
            continue
        # Only an identical claim makes this one redundant. "Rehbergplatz 4"
        # elsewhere in the text does not cover a bare "Rehbergplatz".
        if any(d.get("type") == "ADDRESS" and low == d.get("value", "").lower() for d in dets):
            continue
        if len(verdicts) >= settings.gliner_street_max_candidates:
            break
        keep = await asyncio.to_thread(
            gliner_detect.street_name_keep, value, text, settings.gliner_street_floor
        )
        verdicts[low] = keep
        if keep:
            out.append({"type": "ADDRESS", "value": value, "score": float(sp.get("score", 0.0))})
    return out


#: A postcode and its town, nothing else: "50667 köln", "60313 Frankfurt am
#: Main", "83022 St. Johann". Five digits cover the German, French, Italian,
#: Spanish and US formats.
_POSTCODE_TOWN_RE = re.compile(r"\d{5}(?:[^\S\n]+[^\W\d_](?:[^\W\d_]|[.\-'’])*){1,3}")


def _postcode_towns_among_places(dets: list[dict], spans: list[dict]) -> list[dict]:
    """ADDRESS claims for the "place" spans that are a postcode and its town.

    The net finds "50667 Köln" by the town's capital letter. A message typed in
    lowercase has none, and the rule cannot simply drop the requirement:
    "10000 schritte" has the same shape. GLiNER reads "50667 köln" as a
    "place" - a contrast label, never emitted - so the postcode stayed readable.
    A place that starts with a postcode is an address by the net's own
    definition; the model says it is a place, the digits say which kind.
    """
    have = {d.get("value", "").lower() for d in dets if d.get("type") == "ADDRESS"}
    out: list[dict] = []
    for sp in spans:
        if sp.get("label") != "place":
            continue
        value = sp.get("text", "").strip()
        if value.lower() in have or not _POSTCODE_TOWN_RE.fullmatch(value):
            continue
        have.add(value.lower())
        out.append({"type": "ADDRESS", "value": value, "score": float(sp.get("score", 0.0))})
    return out


# What may stand between a name and the entity beside it. No hyphen: a cut
# behind "Yıldırım-" runs through a double name, and that claim is left alone.
_NAME_EDGE_CHARS = " \t.,;:!?()[]{}\"'„“”‚‘’«»"


def _names_beside(
    text: str, start: int, end: int, others: list[tuple[int, int]]
) -> list[tuple[int, int]]:
    """Where the name stands in a PERSON span, for each entity the span cuts through.

    The entity has to reach past the claim: "Elif Yıldırım von der | Brenner"
    holds the first word of "Brenner Fördertechnik GmbH". An entity that lies
    inside the claim may be part of the name - "Tim von Essen", with the town
    scored as a place - and cutting there would leave the surname readable.

    And only a span of the shape name - lowercase words - entity yields one.
    Without the words in between, the cut would fall inside what may be one
    name ("Jack | London Verlag"), so that span yields nothing.
    """
    names: list[tuple[int, int]] = []
    for o_start, o_end in others:
        if o_end <= start or o_start >= end:
            continue
        if o_start > start and o_end > end:  # starts in the claim, ends behind it
            lo, hi, joint = start, o_start, -1
        elif o_start < start and o_end < end:  # starts in front of it, ends inside
            lo, hi, joint = o_end, end, 0
        else:
            # Inside the claim, or over all of it: the claim does not cut
            # through this entity. The second is the veto's question.
            continue
        toks = [(lo + m.start(), lo + m.end()) for m in re.finditer(r"\S+", text[lo:hi])]
        if not toks or not ner.is_edge_junk(text[slice(*toks[joint])]):
            continue
        while toks and ner.is_edge_junk(text[slice(*toks[0])]):
            toks.pop(0)
        while toks and ner.is_edge_junk(text[slice(*toks[-1])]):
            toks.pop()
        if not toks:
            continue
        n_start, n_end = toks[0][0], toks[-1][1]
        while n_start < n_end and text[n_start] in _NAME_EDGE_CHARS:
            n_start += 1
        while n_end > n_start and text[n_end - 1] in _NAME_EDGE_CHARS:
            n_end -= 1
        if n_start < n_end:
            names.append((n_start, n_end))
    return names


def _drop_persons_running_into_an_entity(
    text: str, dets: list[dict], spans: list[dict]
) -> list[dict]:
    """Drop a PERSON claim that covers half of the entity beside it.

    "für Elif Yıldırım von der Brenner Fördertechnik GmbH": spaCy claims "Elif
    Yıldırım von der Brenner" as a person, GLiNER reads a person and a company.
    Each claim contains a name, so both pass every guard, and the replacement
    step paints the longer one. The result was "[PERSON] Fördertechnik GmbH" -
    half a company name inside the person, the other half readable.

    The claim goes only if, at every place it would be painted, a span GLiNER
    scored as something other than a person starts inside it and reaches past
    it, and the name at the other end lies inside a place where a PERSON claim
    that stays is painted. Positions, not values: the same name written with
    two spaces is not found by the shorter claim, and would be left readable.
    Everything short of that keeps the long claim: on lowercase text, on a
    span without positions, on a name nobody else detected, and on a claim
    that holds the whole neighbour - one placeholder then covers both.
    """
    others = [
        (sp["start"], sp["end"])
        for sp in spans
        if sp.get("label") != "person"
        and isinstance(sp.get("start"), int)
        and isinstance(sp.get("end"), int)
        and float(sp.get("score", 0.0)) >= settings.gliner_veto_min_score
    ]
    if not others:
        return dets
    # Shortest first: the name a long claim falls back on is a shorter claim,
    # and it has to be one that stays.
    persons = sorted(
        (d for d in dets if d.get("type") == "PERSON"), key=lambda d: len(d.get("value", ""))
    )
    redacted: list[tuple[int, int]] = []  # where a staying PERSON claim is painted
    dropped: set[int] = set()
    for d in persons:
        painted = find_spans(text, d.get("value", ""))
        if painted and all(
            any(
                any(r_start <= n_start and n_end <= r_end for r_start, r_end in redacted)
                for n_start, n_end in _names_beside(text, s, e, others)
            )
            for s, e in painted
        ):
            logger.debug(
                "person boundary drop: a %d-char claim ran into another entity",
                len(d.get("value", "")),
            )
            dropped.add(id(d))
            continue
        redacted.extend(painted)
    return [d for d in dets if id(d) not in dropped]


def _drop_noun_phrase_persons(text: str, dets: list[dict], doc) -> list[dict]:
    """Drop PERSON claims that are a pronoun or a noun phrase behind its article.

    The verdict is ner.noun_phrase_reason's. Longest claim first: a longer
    claim that stays vouches for the name inside it ("Thomas Fischer" for "der
    Fischer"), one that goes does not ("Acting President" for "President").
    """
    persons = sorted(
        (d for d in dets if d.get("type") == "PERSON"),
        key=lambda d: len(d.get("value", "")),
        reverse=True,
    )
    if not persons:
        return dets
    mixed_case = ner.document_is_mixed_case(text)
    named = bytearray(len(text))  # where a staying PERSON claim is painted
    dropped: set[int] = set()
    for d in persons:
        value = d.get("value", "")
        spans = find_spans(text, value)
        in_longer_name = any(
            all(named[s:e]) and ((s > 0 and named[s - 1]) or (e < len(text) and named[e]))
            for s, e in spans
        )
        reason = ner.noun_phrase_reason(value, spans, text, doc, mixed_case, in_longer_name)
        if reason:
            logger.debug("noun-phrase drop (%s): a %d-char PERSON claim", reason, len(value))
            dropped.add(id(d))
            continue
        for s, e in spans:
            named[s:e] = b"\x01" * (e - s)
    return [d for d in dets if id(d) not in dropped]


async def scrub(
    text: str, options: ScrubOptions, api_key: str | None = None
) -> ScrubResponse:
    """Full scrub pipeline.

    PRIMARY (fast, always-on): spaCy/Presidio NER + the deterministic regex
    safety-net form the detection base. OPTIONAL: the LLM enriches the base with
    context-dependent PII - best-effort, so a timeout/parse error keeps the base
    instead of dropping into a near-empty fallback.

    ``api_key`` is the caller-resolved per-user OpenRouter sub-key; it is used by
    the cloud PII-extraction path so scrubbing bills the user's own budget.
    """
    started = time.perf_counter()

    if len(text) > settings.max_text_length:
        text = text[: settings.max_text_length]

    # Repair PDF-extraction damage before any detector sees the text - see
    # _repair_extraction_artifacts. Done here, once, so every tier benefits and
    # the replacement step works on the same string the detectors matched against.
    text = _repair_extraction_artifacts(text)

    # Resolve language up front - the NER engine needs it. The client's locale
    # hint only ever breaks the zero-evidence tie (see detect_language).
    if options.language in ("de", "en"):
        language = options.language
    else:
        language = detect_language(text, hint=options.language_hint)

    # One parse per request for the PERSON gates, made when the first of them
    # needs it.
    parsed: list = []

    def pos_of_text():
        if not parsed:
            parsed.append(ner.pos_doc(text, language))
        return parsed[0]

    # --- PRIMARY: NER (names + patterns) + deterministic safety-net ----------
    # NER is CPU-bound (spaCy/Presidio); run it off the event loop so concurrent
    # /scrub requests (and /health, /auth) aren't blocked on a single worker.
    ner_detected = (
        await asyncio.to_thread(ner.detect_ner, text, language)
        if settings.ner_enabled
        else []
    )

    # GLiNER: a third deterministic-ish detector in the same PRIMARY tier. Also
    # CPU-bound, so it goes off the event loop for the same reason spaCy does.
    # Contributes [] when the dependency or model is absent, so a deployment
    # without it behaves exactly as before.
    # Street-name answers of this request, shared by the two places that ask.
    street_verdicts: dict[str, bool | None] = {}
    # False unless the name model scored this whole text: off, not loaded and
    # failed all look like "found nothing" in its output.
    gliner_complete = False
    if settings.gliner_enabled:
        import gliner_detect

        # One forward pass, reused for both detection and the veto below.
        # Re-running the model per PERSON candidate costs 4.4x at 1000 chars and
        # 2.8x at 4000 on the production box, for identical output.
        def _gliner_pass(t: str) -> tuple[list[dict], list[dict], bool]:
            gliner_detect.start_pass()
            dets, spans = gliner_detect.detect_gliner_with_spans(t)
            return dets, spans, gliner_detect.pass_complete()

        gliner_dets, gliner_spans, gliner_complete = await asyncio.to_thread(_gliner_pass, text)
        gliner_dets = _drop_concept_only_secrets(gliner_dets)
        # A PERSON claim from GLiNER goes through the same guards NER's own
        # PERSON claims do - the full _keep_person, not just the denylist.
        #
        # The denylist alone was not enough, and the gap shipped: GLiNER labels
        # ROLE NOUNS and PRONOUNS as people, confidently - measured on a real
        # notarial contract, "Der Notar" 0.93, "Käufer" 0.87, "du" 0.97, against
        # "Jonas" 0.97. No threshold separates those, and no word list scales:
        # German makes a new role noun out of any profession.
        #
        # Grammar separates them exactly. spaCy tags Notar/Käufer/Gesellschafter/
        # Nutzer as NOUN, "du"/"ihr" as PRON, "Der"/"Jeder" as DET - and
        # Jonas/Michael/Brandt/Talberg as PROPN. _keep_person's guard 4
        # already requires one PROPN in the span; it simply never saw these,
        # because detect_ner only builds a POS doc when SPACY found a PERSON, and
        # on this text spaCy found nothing.
        #
        # require_capitalization=False for the same reason the LLM path passes it:
        # GLiNER runs on all-lowercase text too, where a real name is legitimately
        # lowercase, and dropping it there would LEAK. The PROPN guard is what
        # does the work here; the caps guard is the one that can fail closed.
        def _addr_needs_doc(d: dict) -> bool:
            v = d.get("value", "")
            return (
                d.get("type") == "ADDRESS"
                and not any(ch.isdigit() for ch in v)
                and not fallback.looks_like_street_name(v)
            )

        if any(d.get("type") == "PERSON" or _addr_needs_doc(d) for d in gliner_dets):
            # `language`, not options.language: the client sends "auto" (or
            # nothing) far more often than it sends a locale, and `or "de"`
            # then ran the GERMAN tagger over ENGLISH text. The guard misreads
            # every tag it gets back and fails open, so the whole filter
            # silently did nothing on English input - which is exactly the
            # configuration the reported document arrived in. `language` is the
            # resolved one, decided 60 lines up for precisely this reason.
            pos = pos_of_text()
            # Computed once per scrub, not per candidate: it is a property of
            # the document, and the guard is called for every occurrence of
            # every PERSON claim.
            mixed_case = ner.document_is_mixed_case(text)
            kept_g: list[dict] = []
            for d in gliner_dets:
                # ADDRESS: keep on EVIDENCE of a real place, drop the concept
                # word. Evidence, in order of strength: a digit (house number or
                # postcode - the net's whole address grammar), a street-type
                # morpheme ("Poststraße", "Hartmannstr." - the beta caught the
                # first digit-only gate leaking exactly this: "Peter wohnt in
                # der Poststraße", GLiNER 0.96, dropped), or a PROPN token
                # ("Am Dünenwald", "Berlin" - named places the morpheme list
                # cannot enumerate). What has none of these is the WORD for an
                # address - "Postleitzahl-Adresse", "Lieferadresse" - and the
                # PERSON-style OOV rescue is deliberately absent here: address
                # concept words are hyphen compounds, which is precisely what a
                # vocabulary lacks, so OOV would rescue the false positive.
                if d.get("type") == "ADDRESS":
                    if _addr_needs_doc(d):
                        v = d.get("value", "")
                        a_start = text.find(v)
                        span = None
                        if pos is not None and a_start >= 0:
                            try:
                                span = pos.char_span(
                                    a_start, a_start + len(v), alignment_mode="expand"
                                )
                            except Exception:  # noqa: BLE001
                                span = None
                        if span is not None and not any(tk.pos_ == "PROPN" for tk in span):
                            continue  # concept word - drop
                    kept_g.append(d)
                    continue
                if d.get("type") != "PERSON":
                    kept_g.append(d)
                    continue
                value = d.get("value", "")
                # Every occurrence, not just the first. GLiNER reports a value,
                # not an offset, so this side has to relocate it - and
                # `text.find` judges whichever occurrence happens to come first,
                # which is not the one the model scored. Measured on a real
                # document: "person" scored inside `IOPoint: personOnSite`, but
                # judged against "that a person is on site" (or the reverse, on
                # a longer text). Whether the guard was right then depended on
                # document order.
                #
                # Keep if any occurrence looks like a name. That is the
                # fail-open direction and it is the one that matches how the
                # detection is used: the value is redacted everywhere it
                # appears, so one genuine occurrence is enough to require it.
                occurrences = _occurrences(text, value)
                # Unresolvable span -> fail open, same as _keep_person does.
                if not occurrences:
                    kept_g.append(d)
                    continue
                verdicts = [
                    ner._keep_person(
                        value, o, o + len(value), None, require_capitalization=False
                    )
                    and ner.zero_shot_person_ok(
                        value, o, o + len(value), pos, mixed_case, d.get("score")
                    )
                    for o in occurrences
                ]
                # MAJORITY, not "any". "Any" was the first cut and it backfired
                # on exactly the words this guard exists to stop: measured on
                # ECHR judgments, "applicant" occurs 372 times, and a word that
                # frequent is guaranteed to appear once without its article
                # ("applicant's", a heading, a list item) - one lenient sample
                # and it survives. Fail-open belongs to UNCERTAINTY, not to
                # evidence: 370 determiner-led occurrences out of 372 is
                # evidence. Ties keep, so a genuine 50/50 still fails open.
                if sum(verdicts) * 2 >= len(verdicts):
                    kept_g.append(d)
            gliner_dets = kept_g
        if settings.gliner_street_promotion:
            gliner_dets = gliner_dets + await _street_names_among_places(
                text, gliner_dets, gliner_spans, street_verdicts
            )
        if settings.gliner_postcode_promotion:
            gliner_dets = gliner_dets + _postcode_towns_among_places(gliner_dets, gliner_spans)
        ner_detected = ner_detected + gliner_dets
    # In a worker thread like the two detectors above. On a digit-dense text of
    # the maximum length the phone recogniser runs for seconds; it is Python
    # code, so the interpreter gives the loop its turn in between. One regex
    # search does not: it holds the interpreter until it returns, which is
    # why the patterns of the net have to stay linear themselves.
    deterministic = await asyncio.to_thread(fallback.detect_safety_net, text) if settings.safety_net else []
    # User's "always redact on device" terms - deterministic, top priority.
    custom = _detect_always_redact(text, options.always_redact)
    base = _merge(_merge(ner_detected, deterministic), custom)
    if settings.address_street_propagation:
        base = _merge(base, _bare_streets_of_addresses(text, base))
    ner_used = settings.ner_enabled and ner.is_ready()

    # GLiNER contrast veto - deliberately outside the LLM branch. Inside it the
    # veto would silently not exist in the one configuration we most want to
    # ship (net + GLiNER, no LLM at all): brands sail through as PERSON because
    # nothing was asked. Measured on 38 real documents, that is where "Nokia",
    # "Apple", "Samsung" and "Arvato Bertelsmann" came from.
    #
    # Two bars, because the cost of being wrong is asymmetric:
    #   tentative      -> any competing label wins (NER already doubted it)
    #   Not tentative  -> the contrast label must win DECISIVELY (>= 0.95), since a
    #                     wrong veto here leaks a real name.
    if settings.gliner_enabled and settings.gliner_veto:
        import gliner_detect

        kept: list[dict] = []
        for d in base:
            if d.get("type") != "PERSON":
                kept.append(d)
                continue
            label, score, margin = gliner_detect.verdict_from_spans(
                gliner_spans, d.get("value", "")
            )
            if label in gliner_detect.VETO_LABELS and (
                d.get("tentative")
                or (
                    score >= settings.gliner_veto_min_score
                    and margin >= settings.gliner_veto_person_margin
                )
            ):
                logger.debug(
                    "gliner veto: PERSON candidate better explained as %s "
                    "(score %.2f, margin %+.2f)",
                    label,
                    score,
                    margin,
                )
                continue
            kept.append(d)
        base = kept

    # There is no LLM extraction tier. Detection is complete at this point: NER,
    # the deterministic net and GLiNER, with the guards above. What follows are
    # the cross-detector gates.
    detected = base

    # Identifier-typed claims that carry no identifier - see
    # _drop_label_only_identifiers. Applied here, after every detector, so it
    # covers the net, NER, GLiNER and the LLM with one rule rather than four.
    detected = _drop_label_only_identifiers(detected)
    detected = _drop_structurally_impossible(detected)

    # Pronouns and noun phrases among the PERSON claims, before the cross-check:
    # this gate asks no model, and what it drops the cross-check need not score.
    if settings.person_noun_phrase_guard and any(d.get("type") == "PERSON" for d in detected):
        detected = _drop_noun_phrase_persons(text, detected, pos_of_text())

    # V1 cross-check, the last of the PERSON gates. It runs after every detector
    # and veto, so it judges exactly what would otherwise ship. One GLiNER query
    # per surviving PERSON claim,
    # over the claim's own context; only a real verdict below the floor drops
    # it (person_score returns None for "no verdict" -> keep). Sweep table and
    # the accepted recall cost are documented at the config knobs.
    if settings.gliner_enabled and settings.gliner_person_crosscheck:
        import gliner_detect as _gd

        # One POS doc for hygiene at this gate. The GLiNER path strips fused
        # prefixes too, but spaCy's own claims arrive here unstripped - the
        # term sheet's "Beispiel-Meilensteine Jonas" came from both detectors,
        # and fixing only one path left the other's copy painting the prefix.
        pos_cc = (
            pos_of_text()
            if any(d.get("type") == "PERSON" for d in detected)
            else None
        )
        _person_values = {
            d.get("value", "").lower() for d in detected if d.get("type") == "PERSON"
        }
        seen_cc: set[str] = set()
        kept_cc: list[dict] = []
        for d in detected:
            # CUSTOM (always-redact) claims are a different type entirely and
            # never reach this branch; only PERSON is gated.
            if d.get("type") != "PERSON":
                kept_cc.append(d)
                continue
            value = d.get("value", "")
            at = text.find(value)
            if at >= 0:
                stripped = ner.strip_leading_common_nouns(value, at, pos_cc)
                # Accept only when the stripped name is independently detected:
                # then this is convergence of two claims onto one value, and a
                # wrong strip is impossible. Without that check, stripping the
                # OOV compound off "Paul-Heinz Müller" would LEAK the given
                # name - hygiene must not be able to cost recall.
                if stripped != value and stripped.lower() in _person_values:
                    d = dict(d, value=stripped)
                    value = stripped
            if value.lower() in seen_cc:
                continue  # hygiene can converge two claims onto one value
            seen_cc.add(value.lower())
            keep = await asyncio.to_thread(
                _gd.person_crosscheck_keep,
                value,
                text,
                settings.gliner_crosscheck_floor,
                settings.gliner_crosscheck_majority,
            )
            if keep is False:
                # Not a person, but possibly a street: "Rehbergplatz" proposed
                # as a name must end up redacted as an address, not cleared.
                if settings.gliner_street_promotion and fallback.looks_like_street_name(value):
                    low = value.lower()
                    if low not in street_verdicts:
                        street_verdicts[low] = await asyncio.to_thread(
                            _gd.street_name_keep, value, text, settings.gliner_street_floor
                        )
                    is_street = street_verdicts[low]
                else:
                    is_street = False
                if is_street:
                    if not any(
                        o.get("type") == "ADDRESS" and value.lower() == o.get("value", "").lower()
                        for o in detected
                    ):
                        kept_cc.append(
                            {"type": "ADDRESS", "value": value, "score": d.get("score", 0.0)}
                        )
                    continue
                # Type and length only: the value may be personal data after all.
                logger.debug("crosscheck drop: %s, %d chars", d.get("type"), len(value))
                continue
            kept_cc.append(d)
        detected = kept_cc

    # After the cross-check, so the name a long claim falls back on is one that
    # has passed every gate.
    if settings.gliner_enabled and settings.gliner_person_boundary:
        detected = _drop_persons_running_into_an_entity(text, detected, gliner_spans)

    # Drop DATE entities that are relative durations ("3 Wochen") - not PII.
    if settings.drop_relative_durations:
        detected = [
            d
            for d in detected
            if not (d.get("type") == "DATE" and _is_relative_duration(d.get("value", "")))
        ]

    # User's "never redact" allow-list - applied after every detector (incl. the
    # LLM) so it suppresses false positives from any source. Whole-value,
    # case-insensitive match. CUSTOM (an always_redact entry) is exempt, so an
    # overlapping allow-list entry cannot silently un-redact it.
    detected = _apply_never_redact(detected, options.never_redact)

    # Per-request type policy: drop the entity types the user turned off. CUSTOM
    # (the always_redact list) is a hard override and is never dropped. Empty = all.
    if options.disabled_types:
        off = set(options.disabled_types) - {"CUSTOM"}
        detected = [d for d in detected if d.get("type") not in off]

    # After every gate, the allow-list and the type policy, so only numbers
    # that are redacted are searched for; a spelling on the allow-list stays.
    if settings.number_spelling_propagation:
        found = _other_spellings_of_numbers(text, detected)
        detected = detected + _apply_never_redact(found, options.never_redact)

    model_used = "presidio-ner" if ner_used else "presidio-fallback"

    scrubbed, entities = pseudonymize(text, detected, options)

    metadata = ScrubMetadata(
        model_used=model_used,
        processing_time_ms=int(round((time.perf_counter() - started) * 1000)),
        # True only when the NER engine itself is down (regex net alone) - the
        # one state the "eingeschränkte Erkennung" warning should describe.
        fallback_mode=not ner_used,
        language_detected=language,
        ner_used=ner_used,
        gliner_used=gliner_complete,
        skip_reason=None if ner_used else "ner_unavailable",
        low_case_signal=not any(c.isupper() for c in text),
    )

    return ScrubResponse(
        scrubbed=scrubbed,
        original_length=len(text),
        scrubbed_length=len(scrubbed),
        entities=entities if options.show_entities else [],
        metadata=metadata,
    )
