"""Compare QUON's detection with another detector on identical inputs.

Three steps, so a detector in another runtime only has to read one JSONL file
and write another:

    python -m tests.compare_detectors sets  --out RUN/sets [--tab DIR]
        [--samples FILE --samples-gold FILE] [--realworld]
    python -m tests.compare_detectors quon  --sets RUN/sets --out RUN/quon
    <other detector>   reads RUN/sets/<set>.jsonl, writes RUN/<name>/<set>.jsonl
    python -m tests.compare_detectors score --sets RUN/sets --out RUN/report \
        --system QUON=RUN/quon:quon --system B=RUN/b:guardrail ...

A set line is ``{"id", "set", "lang", "text", "must", "must_not", "gold_spans"}``.
A detector line is ``{"id", "ms", "spans": [{"start", "end", "type", "raw"?}]}``
with offsets as Python string indices into ``text``. The ``guardrail`` label
map reads the output of DFKI's Privacy Guardrail browser extension (code and
model weights Apache-2.0). Nothing here imports or runs their code: a bridge
script kept outside this repository calls it and writes the detector file.

One rule scores every system. A gold item is hidden only if every letter and
digit of every place it occurs is covered by a redaction; a partly hidden item
is a leak. For names and addresses the places are their distinctive words, the
ones ``test_api.grade_case`` checks (an honorific left in clear is no leak);
for everything else each occurrence of the whole value, minus a leading label
such as ``https://`` or ``API_KEY=``. Overlapping spans of one system are
merged into one redaction first. A redaction on a word the set says must stay
is a false positive whatever its category; one that overlaps no gold item is a
false positive when its category is one the set labels, and is listed apart as
a policy difference when it is not (an organisation name in a set that never
labels organisations). Types do not decide whether an item was hidden;
whether the category also matched is reported beside it.

Real sets (``--realworld``) are written with mode 600 into the directory given,
which must not be inside the repository. Their report keeps values out of the
summary: counts and categories only, values in a separate private file.
"""

from __future__ import annotations

import argparse
import asyncio
import difflib
import json
import math
import os
import random
import re
import resource
import socket
import statistics
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
SERVICE_DIR = TESTS_DIR.parent
for p in (str(SERVICE_DIR), str(TESTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

#: The scrubber cuts input here; every system is handed the same prefix.
MAX_CHARS = 50_000

# ----------------------------------------------------------------- categories

#: Categories every system's labels are mapped onto. The first group is what
#: QUON's gold labels; the second exists on the other side only.
CATEGORIES = (
    "PERSON", "ADDRESS", "EMAIL", "PHONE", "BANK", "CARD", "DATE", "DATE of birth", "AMOUNT", "ID",
    "SECRET", "NETWORK", "HANDLE",
    "ORG", "LOCATION", "SPECIAL", "ROLE", "OTHER",
)

QUON_TYPES = {
    "PERSON": "PERSON", "ADDRESS": "ADDRESS", "EMAIL": "EMAIL", "PHONE": "PHONE",
    "IBAN": "BANK", "ROUTING": "BANK", "CREDIT_CARD": "CARD", "DATE": "DATE",
    "FINANCIAL_AMOUNT": "AMOUNT", "AMOUNT": "AMOUNT", "TAX_ID": "ID", "INSURANCE_ID": "ID",
    "CREDENTIAL": "SECRET", "PIN": "SECRET", "INTERNAL_URL": "NETWORK", "URL": "NETWORK",
    "CUSTOM": "OTHER", "OTHER": "ID", "ORGANIZATION": "ORG", "USERNAME": "HANDLE",
}

# Privacy Guardrail: the model's own labels first, the extension's types for
# spans that carry no model label (its pattern recognizers).
GUARDRAIL_RAW = {
    "PERSON_NAME": "PERSON", "PERSON_ALIAS": "PERSON", "POSTAL_ADDRESS": "ADDRESS",
    "EMAIL_ADDRESS": "EMAIL", "PHONE_NUMBER": "PHONE", "BANK_ACCOUNT_IDENTIFIER": "BANK",
    "PAYMENT_CARD": "CARD", "PAYMENT_CARD_SECURITY": "CARD", "DATE_OF_BIRTH": "DATE",
    "FINANCIAL_AMOUNT": "AMOUNT", "PERSON_IDENTIFIER": "ID", "DOCUMENT_IDENTIFIER": "ID",
    "DOCUMENT_REFERENCE": "ID", "ACCOUNT_IDENTIFIER": "ID", "ORGANIZATION_IDENTIFIER": "ID",
    "VEHICLE_IDENTIFIER": "ID", "AUTH_SECRET": "SECRET", "IP_ADDRESS": "NETWORK",
    "DEVICE_IDENTIFIER": "NETWORK", "IDENTIFYING_LINK": "NETWORK", "CONTACT_HANDLE": "HANDLE",
    "ORGANIZATION_NAME": "ORG", "LOCATION": "LOCATION", "GEO_LOCATION": "LOCATION",
    "HEALTH_DATA": "SPECIAL", "BIOMETRIC_DATA": "SPECIAL", "ETHNIC_ORIGIN": "SPECIAL",
    "POLITICAL_OPINION": "SPECIAL", "RELIGION_OR_BELIEF": "SPECIAL",
    "SEXUAL_ORIENTATION": "SPECIAL", "TRADE_UNION_MEMBERSHIP": "SPECIAL",
    "CRIMINAL_OFFENCE_DATA": "SPECIAL", "PERSON_ROLE_OR_TITLE": "ROLE",
    "PERSON_ATTRIBUTE": "ROLE", "PROPER_NAME": "OTHER",
}
GUARDRAIL_TYPES = {
    "PERSON": "PERSON", "EMAIL": "EMAIL", "PHONE": "PHONE", "CREDIT_CARD": "CARD",
    "SSN": "ID", "IBAN": "BANK", "BANK_ACCOUNT": "BANK", "IP_ADDRESS": "NETWORK",
    "URL": "NETWORK", "LOCATION": "LOCATION", "ORGANIZATION": "ORG", "ADDRESS": "ADDRESS",
    "USERNAME": "HANDLE", "PASSWORD": "SECRET", "DATE": "DATE", "MISC": "OTHER",
}

LABEL_MAPS: dict[str, tuple[dict, dict]] = {
    "quon": (QUON_TYPES, {}),
    "guardrail": (GUARDRAIL_TYPES, GUARDRAIL_RAW),
}

#: TAB's entity types, for its annotations.
TAB_TYPES = {
    "PERSON": "PERSON", "CODE": "ID", "DATETIME": "DATE", "LOC": "LOCATION", "ORG": "ORG",
    "DEM": "SPECIAL", "QUANTITY": "AMOUNT", "MISC": "OTHER",
}

#: A street address labelled as a place hides the same text; the placeholder
#: differs, the privacy outcome does not.
SAME_CATEGORY = {("ADDRESS", "LOCATION"), ("LOCATION", "ADDRESS")}


def category_of(span: dict, mapname: str) -> str:
    # A combined system (one detector's spans plus another's) names the map
    # per span.
    types, raws = LABEL_MAPS[span.get("map", mapname)]
    raw = (span.get("raw") or "").removeprefix("B-").removeprefix("I-")
    if raw and raw in raws:
        return raws[raw]
    return types.get(span.get("type", ""), "OTHER")


def gold_category(gtype: str) -> str:
    return QUON_TYPES.get(gtype, TAB_TYPES.get(gtype, "OTHER"))


# ----------------------------------------------------------------- set files


def _write_jsonl(path: Path, rows: list[dict], private: bool) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    if private:
        os.chmod(path, 0o600)


def read_jsonl(path: Path) -> list[dict]:
    # split("\n"), not splitlines(): U+2028 inside an OCR'd page would split a
    # record in half (see holdout_transfer.load).
    out = []
    for line in path.read_text(encoding="utf-8").split("\n"):
        if line.strip():
            out.append(json.loads(line))
    return out


def _value_case(set_name: str, cid: str, lang: str | None, text: str, must, must_not,
                kind: str, policy: str | None = None, quon_lang: str = "auto",
                may=()) -> dict:
    from expectations import normalize_tokens

    return {
        "id": cid, "set": set_name, "lang": lang, "kind": kind, "policy": policy,
        "quon_language": quon_lang, "text": text[:MAX_CHARS],
        "must": normalize_tokens(must),
        "must_not": [m["value"] if isinstance(m, dict) else m for m in must_not],
        "may": list(may), "gold_spans": [],
    }


def build_corpus(n: int) -> list[dict]:
    from synth import generate_corpus

    rows = []
    for c in generate_corpus(target=n):
        rows.append(_value_case("corpus", c["id"], c["language"], c["input"],
                                c["must_anonymize"], c["must_not_anonymize"],
                                c.get("slice", "-"), c.get("policy")))
    return rows


_DATE_SHAPE = re.compile(
    r"^\d{1,2}[./]\d{1,2}[./]\d{2,4}$|^\d{4}-\d{2}-\d{2}$|"
    r"\b(Jan|Feb|M[aä]r|Apr|Ma[iy]|Jun|Jul|Aug|Sep|O[ck]t|Nov|De[cz])[a-zä]*\b", re.IGNORECASE)
_AMOUNT_SHAPE = re.compile(r"[€$£]|\b(EUR|USD|Euro|Mio|Mrd|million|billion)\b", re.IGNORECASE)


def _golden_type(value: str, inferred: str) -> str:
    """Most golden values are bare strings typed by ``infer_entity_type``,
    which reads "14.07.1992" as a phone number, "$4.2M" as a credential and
    "Christoph Maier" as a date.
    Hiding is scored without types, but the per-type table needs them right."""
    if _AMOUNT_SHAPE.search(value) and inferred in ("CREDENTIAL", "PIN", "PHONE", "PERSON"):
        return "FINANCIAL_AMOUNT"
    has_digit = any(ch.isdigit() for ch in value)
    if has_digit and _DATE_SHAPE.search(value) and inferred in ("PHONE", "PIN", "CREDENTIAL", "PERSON"):
        return "DATE"
    if re.fullmatch(r"\d{2,3}/\d{3}/\d{4,5}", value):  # a German tax number
        return "TAX_ID"
    if inferred == "DATE" and not has_digit:  # "Maier" and "Marco" read as months
        return "PERSON"
    return inferred


def build_golden() -> list[dict]:
    from test_texts import TEST_CASES

    rows = [_value_case("golden", c["id"], c["language"], c["input"], c["must_anonymize"],
                        c["must_not_anonymize"], c.get("category", "-"), c.get("policy"))
            for c in TEST_CASES]
    for raw, row in zip(TEST_CASES, rows):
        for item, m in zip(raw["must_anonymize"], row["must"]):
            if isinstance(item, str):
                m["type"] = _golden_type(m["value"], m["type"])
    return rows


def build_stress() -> list[dict]:
    from stress_set import STRESS_CASES

    return [_value_case("stress", c["id"], c["language"], c["input"], c["must_anonymize"],
                        c["must_not_anonymize"], c["kind"], may=c["may_anonymize"])
            for c in STRESS_CASES]


def build_samples(samples: Path, gold: Path) -> list[dict]:
    texts = json.loads(samples.read_text(encoding="utf-8"))
    golds = json.loads(gold.read_text(encoding="utf-8"))
    return [_value_case("samples", s["id"], s["lang"], s["text"],
                        [{"value": v, "type": t} for v, t in golds[s["id"]]], [], "sample")
            for s in texts]


def build_tab(tab_dir: Path, docs: int = 60) -> list[dict]:
    """TAB's test split, first ``docs`` documents in file order.

    Gold is the union over annotators of mentions marked for masking (identifier
    type direct or quasi), deduplicated by offsets: for PERSON on 60 documents that is the
    same 495 spans the detector-verifier trial scored against. Every annotated
    mention, masked or not, is kept as ``annotated`` so a prediction on, say,
    the court's name is not counted as an invention.
    """
    data = json.loads((tab_dir / "echr_test.json").read_text(encoding="utf-8"))
    rows = []
    for doc in data[:docs]:
        text = doc["text"][:MAX_CHARS]
        masked: set[tuple[int, int, str]] = set()
        annotated: set[tuple[int, int, str]] = set()
        for ann in doc["annotations"].values():
            for m in ann["entity_mentions"]:
                s, e, t = m["start_offset"], m["end_offset"], m["entity_type"]
                if e > len(text):
                    continue
                annotated.add((s, e, t))
                if m["identifier_type"] != "NO_MASK":
                    masked.add((s, e, t))
        rows.append({
            "id": doc["doc_id"], "set": "tab", "lang": "en", "kind": "echr",
            "quon_language": "auto", "text": text, "must": [], "must_not": [],
            "gold_spans": [{"start": s, "end": e, "type": t} for s, e, t in sorted(masked)],
            "annotated": [[s, e, t] for s, e, t in sorted(annotated)],
        })
    return rows


def _realworld_dir() -> Path:
    return Path(os.environ.get("QUON_REALWORLD_DIR", "~/.quon/realworld")).expanduser()


def build_realworld() -> dict[str, list[dict]]:
    base = _realworld_dir()
    prompts = [
        {"id": f"p{i:04d}", "set": "prompts", "lang": None, "kind": p.get("source", "-"),
         "quon_language": "auto", "text": p["text"][:MAX_CHARS], "must": [], "must_not": [],
         "gold_spans": []}
        for i, p in enumerate(read_jsonl(base / "prompts.jsonl"))
    ]
    docs = [
        {"id": f"d{i:02d}", "set": "docs", "lang": "de", "kind": "ocr" if d.get("ocr") else "text",
         "quon_language": "de", "text": d["text"][:MAX_CHARS], "must": [], "must_not": [],
         "gold_spans": []}
        for i, d in enumerate(read_jsonl(base / "documents.jsonl"))
    ]
    salted = []
    for i, d in enumerate(read_jsonl(base / "salted.jsonl")):
        text = d["text"][:MAX_CHARS]
        salted.append({
            "id": f"s{i:02d}", "set": "salted", "lang": "de", "kind": "salted",
            "quon_language": "de", "text": text, "must": [], "must_not": [],
            "gold_spans": [{"start": g["start"], "end": g["end"], "type": g["type"]}
                           for g in d["gold"] if g["end"] <= len(text)],
        })
    return {"prompts": prompts, "docs": docs, "salted": salted}


def build_latency(corpus: list[dict], stress: list[dict]) -> list[dict]:
    """Synthetic texts of known length: 30 of ~1,000 characters and one
    20-page document (20 x 2,400 characters), the latter three times."""
    pool = [c["text"] for c in stress] + [c["text"] for c in corpus]
    rows, buf, k = [], "", 0
    for t in pool:
        buf += t + "\n\n"
        if len(buf) >= 1000:
            rows.append({"id": f"k1-{k:02d}", "text": buf[:1000]})
            buf, k = "", k + 1
        if k == 30:
            break
    doc = ""
    for t in pool:
        doc += t + "\n\n"
        if len(doc) >= 48_000:
            break
    doc = doc[:48_000]
    rows += [{"id": f"doc20-r{r}", "text": doc} for r in (1, 2, 3)]
    for r in rows:
        r.update({"set": "latency", "lang": None, "kind": "latency", "quon_language": "auto",
                  "must": [], "must_not": [], "gold_spans": []})
    return rows


def cmd_sets(args) -> None:
    out = Path(args.out).expanduser()
    out.mkdir(parents=True, exist_ok=True)
    corpus = build_corpus(args.corpus_n)
    stress = build_stress()
    sets = {"corpus": corpus, "golden": build_golden(), "stress": stress,
            "latency": build_latency(corpus, stress)}
    if args.samples:
        sets["samples"] = build_samples(Path(args.samples).expanduser(),
                                        Path(args.samples_gold).expanduser())
    if args.tab:
        sets["tab"] = build_tab(Path(args.tab).expanduser())
    private = False
    if args.realworld:
        repo = SERVICE_DIR.parent.resolve()
        if out.resolve().is_relative_to(repo):
            raise SystemExit("real sets must not be written inside the repository")
        os.chmod(out, 0o700)
        sets.update(build_realworld())
        private = True
    for name, rows in sets.items():
        is_real = name in ("prompts", "docs", "salted")
        _write_jsonl(out / f"{name}.jsonl", rows, private=private and is_real)
        print(f"{name}: {len(rows)} texts, {sum(len(r['text']) for r in rows):,} chars")


# ----------------------------------------------------------------- QUON run


def _block_network() -> None:
    """Refuse every connection that leaves the machine. A run that tried to
    reach a model provider fails instead of measuring the wrong system."""
    real_connect = socket.socket.connect

    def guarded(self, address):
        host = address[0] if isinstance(address, tuple) else address
        if isinstance(host, str) and host not in ("127.0.0.1", "::1", "localhost") \
                and not host.startswith("/"):
            raise RuntimeError(f"network blocked during the comparison run: {host}")
        return real_connect(self, address)

    socket.socket.connect = guarded


def _align(original: str, processed: str) -> list[int]:
    """Index map from ``processed`` back to ``original`` (they differ only
    where the scrubber's repair joined a split umlaut)."""
    if original == processed:
        return list(range(len(processed) + 1))
    mapping = [0] * (len(processed) + 1)
    sm = difflib.SequenceMatcher(None, processed, original, autojunk=False)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        for k in range(i1, i2 + 1):
            mapping[k] = j1 + (k - i1 if tag == "equal" else (j2 - j1) * (k - i1) // max(1, i2 - i1))
    return mapping


def cmd_quon(args) -> None:
    os.environ["GLINER_ENABLED"] = "1"
    os.environ["LLM_ENRICHMENT"] = "false"
    os.environ["PII_BACKEND"] = "local"
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    os.environ["RUNTIME_SETTINGS_PATH"] = str(Path(args.out).expanduser() / "no-runtime-settings.json")
    _block_network()

    from config import settings
    import scrubber
    from models import ScrubOptions

    # Assert the configuration; never remember it.
    assert settings.gliner_enabled, "GLiNER must be on"
    assert not getattr(settings, "llm_enrichment", False), "LLM enrichment must be off"
    assert getattr(settings, "pii_backend", "local") == "local", "PII backend must be local"
    assert not Path(os.environ["RUNTIME_SETTINGS_PATH"]).exists()

    out = Path(args.out).expanduser()
    out.mkdir(parents=True, exist_ok=True)
    sets_dir = Path(args.sets).expanduser()
    names = args.only.split(",") if args.only else [p.stem for p in sorted(sets_dir.glob("*.jsonl"))]

    async def run() -> dict:
        t0 = time.perf_counter()
        await scrubber.scrub("Warm-up: Anna Becker wohnt in der Gartenstraße 4.", ScrubOptions())
        meta = {"load_s": round(time.perf_counter() - t0, 2), "sets": {}}
        for name in names:
            rows = read_jsonl(sets_dir / f"{name}.jsonl")
            outrows = []
            for case in rows:
                text = case["text"]
                t1 = time.perf_counter()
                res = await scrubber.scrub(text, ScrubOptions(
                    language=case.get("quon_language", "auto"), show_entities=True,
                    placeholder_style="typed"))
                ms = (time.perf_counter() - t1) * 1000
                assert res.metadata.ner_used, f"NER did not run on {case['id']}"
                processed = scrubber._repair_extraction_artifacts(text[: settings.max_text_length])
                back = _align(text, processed)
                spans = []
                for e in res.entities:
                    for s, t in scrubber.find_spans(processed, e.value):
                        spans.append({"start": back[s], "end": back[t], "type": e.type})
                outrows.append({"id": case["id"], "ms": round(ms, 2), "spans": spans,
                                "redacted": res.scrubbed})
            private = name in ("prompts", "docs", "salted")
            _write_jsonl(out / f"{name}.jsonl", outrows, private=private)
            meta["sets"][name] = len(outrows)
            print(f"{name}: {len(outrows)} texts")
        return meta

    meta = asyncio.run(run())
    meta.update({
        "gliner_enabled": settings.gliner_enabled,
        "llm_enrichment": getattr(settings, "llm_enrichment", "absent (tier removed)"),
        "pii_backend": getattr(settings, "pii_backend", "absent (local only)"),
        "network": "blocked",
        "max_rss_mb": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 2**20),
        "spacy_models": [settings.spacy_model_de, settings.spacy_model_en],
        "gliner_model": settings.gliner_model,
    })
    (out / "meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(meta))


# ----------------------------------------------------------------- scoring

_WORD = re.compile(r"[^\W\d_]+", re.UNICODE)


#: A leading label that carries nothing about the person: a URL scheme, the
#: key of a ``KEY=value`` secret, or a short field word such as "MRN" or "Nr."
#: in front of a number. "KV-" stays: it is part of the identifier.
_LABEL_PREFIX = re.compile(
    r"^(?:[a-z][a-z0-9+.-]*://|[A-Za-z_][A-Za-z0-9_.-]*\s*[=:]\s*"
    r"|(?:MRN|Nr|No|ID|PIN|Tel|Fax|Az|Ref|IBAN|BIC|SSN)\.?:?\s+(?=\S*\d))", re.IGNORECASE)


#: Titles and offices that TAB's annotators include in a name mention ("Lord
#: Justice Nourse", "Judge Kalaydjieva"). Like "Dr." in ``grade_case``, leaving
#: one in clear names nobody.
_TITLE_WORDS = frozenset({
    "lord", "lady", "sir", "dame", "justice", "judge", "doctor", "professor", "qc", "kc",
    "lj", "mp", "hon", "rev", "president", "general", "chief", "baron", "baroness",
    "richter", "richterin", "rechtsanwalt", "rechtsanwältin", "professorin",
})


def _literal(text: str, value: str) -> list[tuple[int, int]]:
    from scrubber import find_spans

    occ = list(find_spans(text, value))
    if not occ and value in text:  # a value broken across a line keeps its own shape
        occ = [(m.start(), m.end()) for m in re.finditer(re.escape(value), text)]
    return occ


def _places(text: str, value: str, gtype: str,
            keep: list[tuple[int, int]] = ()) -> list[tuple[int, int]]:
    """The places a gold value can leak from, as ``(start, end)`` ranges whose
    letters and digits must all be covered.

    Atomic values (e-mail, IBAN, identifiers...) are one place per occurrence,
    minus a leading label. Names and addresses are one place per distinctive
    word, the words ``test_api.grade_case`` checks; honorifics such as "Dr."
    stay in clear by design and are not places, and neither is a lower-case
    word inside a capitalised name ("Yasemin auch Schlauchin"). A word is
    bounded by letters only, so OCR damage like "Ha1verson" still has its two
    halves found. A word inside a must-not value (``keep``) is not a place:
    "Zimmermann" in a company name the set says must stay.
    """
    from test_api import _ATOMIC_TYPES, _value_components

    if gtype not in _ATOMIC_TYPES:
        comps = [w for w in _value_components({"value": value, "type": gtype})
                 if w.lower() not in _TITLE_WORDS]
        if any(w[:1].isupper() for w in comps):
            filler = {t for t in value.split() if t.isalpha() and t.islower()}
            comps = [w for w in comps if w not in filler]
        comps = comps or [value]
        if comps != [value]:
            found = {(m.start(), m.end()) for w in comps for m in
                     re.finditer(rf"(?<![^\W\d_]){re.escape(w)}(?![^\W\d_])", text, re.IGNORECASE)
                     if not any(a <= m.start() and m.end() <= b for a, b in keep)}
            if found:
                return sorted(found)
    occ = _literal(text, value)
    m = _LABEL_PREFIX.match(value)
    skip = m.end() if m and m.end() < len(value) else 0
    return sorted({(s + skip if text[s:s + skip].lower() == value[:skip].lower() else s, e)
                   for s, e in occ})


def _covered(text: str, spans: list[dict]) -> bytearray:
    cov = bytearray(len(text))
    for s in spans:
        for i in range(max(0, s["start"]), min(len(text), s["end"])):
            cov[i] = 1
    return cov


def _hidden(text: str, cov: bytearray, occ: list[tuple[int, int]]) -> bool:
    return all(cov[i] or not text[i].isalnum() for s, e in occ for i in range(s, e))


def _overlaps(a: tuple[int, int], b: tuple[int, int]) -> bool:
    return a[0] < b[1] and b[0] < a[1]


def wilson(k: int, n: int) -> tuple[float, float]:
    if n == 0:
        return (0.0, 1.0)
    z = 1.96
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (max(0.0, c - h), min(1.0, c + h))


_BIRTH_CONTEXT = re.compile(r"(geb\.|geboren|Geburtsdatum|Geburtstag|\bborn\b|\bDOB\b|"
                            r"date of birth|birth ?date)\W{0,12}$", re.IGNORECASE)


def _clusters(text: str, pred: list[dict]) -> list[dict]:
    """Overlapping spans of one system as one redaction, so a system that
    reports "Hauptstraße 42, 10115 Berlin" and its two parts is not counted
    three times. The longest member names the category. A span with no
    letter or digit hides nothing and is dropped."""
    spans = sorted((p for p in pred if any(ch.isalnum() for ch in text[p["start"]:p["end"]])),
                   key=lambda p: (p["start"], -p["end"]))
    out: list[dict] = []
    for p in spans:
        if out and p["start"] < out[-1]["end"]:
            last = out[-1]
            if p["end"] - p["start"] > last["_len"]:
                last.update(cat=p["cat"], _len=p["end"] - p["start"])
            last["end"] = max(last["end"], p["end"])
        else:
            out.append({"start": p["start"], "end": p["end"], "cat": p["cat"],
                        "_len": p["end"] - p["start"]})
    return out


def score_case(case: dict, pred: list[dict], mapname: str) -> dict:
    """Score one text for one system. Returns gold outcomes and span verdicts."""
    text = case["text"]
    pred = [dict(p, cat=category_of(p, mapname)) for p in pred if p["end"] > p["start"]]
    cov = _covered(text, pred)
    must_not = []
    mn_occ = []
    for v in case.get("must_not", []):
        occ = _literal(text, v)
        mn_occ += occ
        must_not.append({"value": v, "kept": not occ or not any(
            cov[i] and text[i].isalnum() for s, e in occ for i in range(s, e))})
    # "occ": the places that must be covered; "extent": where a span counts as
    # aimed at this item (a house number belongs to its address even though
    # only the street name is a place).
    gold = []
    if case.get("gold_spans"):
        for g in case["gold_spans"]:
            value = text[g["start"]:g["end"]]
            places = [(g["start"] + a, g["start"] + b)
                      for a, b in _places(value, value, g["type"])]
            gold.append({"value": value, "type": g["type"], "occ": places,
                         "extent": places + [(g["start"], g["end"])]})
    for m in case.get("must", []):
        occ = _places(text, m["value"], m["type"], keep=mn_occ)
        gold.append({"value": m["value"], "type": m["type"], "occ": occ,
                     "extent": occ + _literal(text, m["value"])})
    outcomes = []
    for g in gold:
        cat = gold_category(g["type"])
        birth = cat == "DATE" and any(_BIRTH_CONTEXT.search(text[max(0, s - 40):s])
                                      for s, _ in g["extent"])
        if not g["occ"]:
            outcomes.append({"value": g["value"], "cat": cat, "hidden": None, "typed": None,
                             "birth": birth})
            continue
        hit = [p for p in pred if any(_overlaps((p["start"], p["end"]), o) for o in g["extent"])]
        typed = any(p["cat"] == cat or (p["cat"], cat) in SAME_CATEGORY for p in hit)
        outcomes.append({"value": g["value"], "cat": cat, "hidden": _hidden(text, cov, g["occ"]),
                         "typed": typed, "birth": birth})
    gold_ext = [o for g in gold for o in g["extent"]]
    annotated = [(a[0], a[1]) for a in case.get("annotated", [])]
    may = [o for v in case.get("may", []) for o in _literal(text, v)]
    verdicts = []
    for p in _clusters(text, pred):
        span = (p["start"], p["end"])
        if any(_overlaps(span, o) for o in gold_ext):
            v = "tp"
        elif any(_overlaps(span, o) for o in mn_occ):
            v = "fp_must_not"
        elif any(_overlaps(span, o) for o in may):
            v = "neutral"
        elif any(_overlaps(span, o) for o in annotated):
            v = "annotated"
        else:
            v = "unexplained"
        verdicts.append({"text": text[p["start"]:p["end"]], "cat": p["cat"], "verdict": v,
                         "start": p["start"], "end": p["end"]})
    return {"gold": outcomes, "must_not": must_not, "spans": verdicts,
            "covered_chars": sum(1 for i, c in enumerate(cov) if c and text[i].isalnum())}


def load_system(spec: str) -> tuple[str, Path, str]:
    name, rest = spec.split("=", 1)
    path, _, mapname = rest.rpartition(":")
    return name, Path(path).expanduser(), mapname


def score_run(sets_dir: Path, systems: list[tuple[str, Path, str]], only: list[str] | None):
    results: dict = {}
    for set_path in sorted(sets_dir.glob("*.jsonl")):
        sname = set_path.stem
        if only and sname not in only:
            continue
        cases = read_jsonl(set_path)
        results[sname] = {"cases": {c["id"]: c for c in cases}, "systems": {}}
        for name, path, mapname in systems:
            f = path / f"{sname}.jsonl"
            if not f.exists():
                continue
            preds = {r["id"]: r for r in read_jsonl(f)}
            per_case = {}
            for c in cases:
                if c["id"] not in preds:
                    continue
                r = preds[c["id"]]
                per_case[c["id"]] = dict(score_case(c, r["spans"], mapname), ms=r.get("ms"))
            results[sname]["systems"][name] = per_case
    return results


def _pct(k: int, n: int) -> str:
    return f"{100 * k / n:.1f}%" if n else "-"


def recall_table(res: dict, set_name: str, by_lang: bool = True) -> tuple[str, dict]:
    cases = res["cases"]
    systems = list(res["systems"])
    agg: dict = defaultdict(lambda: defaultdict(lambda: [0, 0, 0]))  # sys -> (cat, lang) -> found,total,typed
    for sname, per_case in res["systems"].items():
        for cid, sc in per_case.items():
            c = cases[cid]
            if c.get("policy") == "unmarked_secret":
                continue
            lang = c.get("lang") or "-"
            for g in sc["gold"]:
                if g["hidden"] is None:
                    continue
                keys = [(g["cat"], lang), (g["cat"], "all"), ("ALL", lang), ("ALL", "all")]
                if g.get("birth"):
                    keys += [("DATE of birth", lang), ("DATE of birth", "all")]
                for key in keys:
                    cell = agg[sname][key]
                    cell[1] += 1
                    if g["hidden"]:
                        cell[0] += 1
                        if g["typed"]:
                            cell[2] += 1
    langs = ["all"] + (sorted({k[1] for s in agg.values() for k in s} - {"all"}) if by_lang else [])
    cats = [c for c in ("ALL",) + CATEGORIES if any((c, "all") in agg[s] for s in systems)]
    lines = [f"| category | lang | n | " + " | ".join(f"{s} hidden" for s in systems)
             + " | " + " | ".join(f"{s} typed" for s in systems) + " |",
             "|" + "---|" * (3 + 2 * len(systems))]
    for cat in cats:
        for lang in langs:
            n = max((agg[s][(cat, lang)][1] for s in systems), default=0)
            if not n:
                continue
            row = [cat, lang, str(n)]
            row += [_pct(agg[s][(cat, lang)][0], agg[s][(cat, lang)][1]) for s in systems]
            row += [_pct(agg[s][(cat, lang)][2], agg[s][(cat, lang)][1]) for s in systems]
            lines.append("| " + " | ".join(row) + " |")
    return "\n".join(lines), agg


#: Categories one policy redacts and the other keeps on purpose; reported
#: beside the false-positive total so a reader can take them out.
POLICY_SPLIT = frozenset({"ORG", "LOCATION", "ROLE"})


def span_table(res: dict, gold_cats: set[str]) -> tuple[str, dict]:
    """Redaction verdicts per system (overlapping spans merged first).

    On a must-not word: a false positive whatever its category, since the set
    says that word stays. On nothing labelled: a false positive in a category
    the set labels, a policy extra in one it does not. The second false-positive
    column leaves out organisations, places and roles, which their product
    redacts by design and QUON keeps by design."""
    systems = list(res["systems"])
    stats = {}
    for s, per_case in res["systems"].items():
        v = Counter()
        fp_cats = Counter()
        extra = Counter()
        mn_total = mn_kept = 0
        for sc in per_case.values():
            for sp in sc["spans"]:
                verdict = sp["verdict"]
                if verdict == "unexplained" and sp["cat"] not in gold_cats:
                    extra[sp["cat"]] += 1
                    verdict = "extra"
                elif verdict in ("unexplained", "fp_must_not"):
                    fp_cats[sp["cat"]] += 1
                v[verdict] += 1
            mn_total += len(sc["must_not"])
            mn_kept += sum(1 for m in sc["must_not"] if m["kept"])
        fp = v["unexplained"] + v["fp_must_not"]
        fp_core = fp - sum(n for c, n in fp_cats.items() if c in POLICY_SPLIT)
        stats[s] = {"tp": v["tp"], "fp": fp, "fp_core": fp_core, "fp_must_not": v["fp_must_not"],
                    "fp_by_category": dict(fp_cats), "unexplained": v["unexplained"],
                    "annotated": v["annotated"], "neutral": v["neutral"], "extra": dict(extra),
                    "must_not": (mn_kept, mn_total),
                    "precision": v["tp"] / (v["tp"] + fp) if v["tp"] + fp else None,
                    "precision_core": v["tp"] / (v["tp"] + fp_core) if v["tp"] + fp_core else None}

    def cats(c: dict) -> str:
        return ", ".join(f"{k} {n}" for k, n in sorted(c.items(), key=lambda x: -x[1])) or "0"

    def pct(x):
        return f"{100 * x:.1f}%" if x is not None else "-"

    lines = ["| system | redactions on gold | false positives | without ORG/LOCATION/ROLE | "
             "on a must-not word | by category | policy extras (category the set does not "
             "label) | must-not words kept | precision | precision without ORG/LOCATION/ROLE |",
             "|---|---|---|---|---|---|---|---|---|---|"]
    for s in systems:
        st = stats[s]
        kept, total = st["must_not"]
        lines.append(f"| {s} | {st['tp']} | {st['fp']} | {st['fp_core']} | {st['fp_must_not']} | "
                     f"{cats(st['fp_by_category'])} | {cats(st['extra'])} | "
                     f"{_pct(kept, total)} ({kept}/{total}) | {pct(st['precision'])} | "
                     f"{pct(st['precision_core'])} |")
    return "\n".join(lines), stats


def leak_list(res: dict, system: str, limit: int = 5000) -> list[str]:
    out = []
    for cid, sc in res["systems"][system].items():
        if res["cases"][cid].get("policy") == "unmarked_secret":
            continue
        for g in sc["gold"]:
            if g["hidden"] is False:
                out.append(f"{cid} {g['cat']} {g['value']!r}")
    return out[:limit]


def fp_list(res: dict, system: str, gold_cats: set[str], limit: int = 5000) -> tuple[list, list]:
    """False positives: spans on nothing the set labels (in a labelled
    category), then must-not words that lost a letter. A span lying on a
    must-not word shows up once, as the word."""
    fps, extras = [], []
    for cid, sc in res["systems"][system].items():
        for sp in sc["spans"]:
            if sp["verdict"] == "fp_must_not":
                fps.append(f"{cid} {sp['cat']} {sp['text']!r} (must-not word)")
            elif sp["verdict"] == "unexplained":
                line = f"{cid} {sp['cat']} {sp['text']!r}"
                (fps if sp["cat"] in gold_cats else extras).append(line)
    return fps[:limit], extras[:limit]


def latency_lines(results: dict, meta: dict) -> list[str]:
    """Timing from the latency set only: it runs with nothing else on the
    machine, the accuracy sets do not."""
    lat = results.get("latency")
    if not lat:
        return []
    out = ["| system | ms per 1,000 chars (30 texts of 1,000) | 20-page document "
           "(48,000 chars), median of 3 | peak RSS (MB) |", "|---|---|---|---|"]
    for s, per_case in lat["systems"].items():
        k1 = [(per_case[c]["ms"], len(lat["cases"][c]["text"])) for c in per_case if c.startswith("k1-")]
        d20 = [per_case[c]["ms"] for c in per_case if c.startswith("doc20")]
        row = [s,
               f"{1000 * sum(m for m, _ in k1) / sum(n for _, n in k1):.0f}" if k1 else "-",
               f"{statistics.median(d20) / 1000:.1f} s" if d20 else "-",
               str(meta.get(s, {}).get("max_rss_mb", "-"))]
        out.append("| " + " | ".join(row) + " |")
    return out


def disagreement(res: dict, x: str, y: str) -> dict:
    """Spans system ``x`` flags that no span of ``y`` touches, by category."""
    only = Counter()
    both = Counter()
    examples = []
    for cid, sc in res["systems"][x].items():
        other = res["systems"].get(y, {}).get(cid)
        if other is None:
            continue
        ys = [(s["start"], s["end"]) for s in other["spans"]]
        for sp in sc["spans"]:
            if any(_overlaps((sp["start"], sp["end"]), o) for o in ys):
                both[sp["cat"]] += 1
            else:
                only[sp["cat"]] += 1
                examples.append((cid, sp))
    return {"only": only, "both": both, "examples": examples}


_ORG_SUFFIX = re.compile(r"\b(GmbH|AG|KG|e\.V\.|Ltd|Inc|LLC|SE|GbR|mbH|Co)\b\.?", re.IGNORECASE)


def shape_class(value: str, vocab) -> str:
    """Coarse class of a flagged value, so a disagreement can be reviewed
    without printing it."""
    v = value.strip()
    words = v.split()
    digits = sum(ch.isdigit() for ch in v)
    letters = sum(ch.isalpha() for ch in v)
    if "@" in v:
        return "e-mail shape"
    if digits and letters == 0:
        return "digits only"
    if digits and digits >= letters:
        return "identifier (mostly digits)"
    if digits:
        return "letters with digits"
    if _ORG_SUFFIX.search(v):
        return "company suffix"
    if len(words) == 1:
        w = words[0]
        known = vocab is not None and w.lower() in vocab
        if w.islower():
            return "single lowercase word, " + ("dictionary word" if known else "not in dictionary")
        return "single capitalised word, " + ("dictionary word" if known else "not in dictionary")
    if all(w[:1].isupper() for w in words if w[:1].isalpha()):
        return "multi-word, all capitalised"
    return "multi-word, mixed case"


def _vocab():
    try:
        import spacy

        nlp = spacy.load("de_core_news_md", exclude=["parser", "ner", "tagger", "lemmatizer",
                                                     "attribute_ruler", "morphologizer"])
        en = spacy.load("en_core_web_md", exclude=["parser", "ner", "tagger", "lemmatizer",
                                                   "attribute_ruler"])
        words = set()
        for model in (nlp, en):
            for key in model.vocab.vectors.keys():
                words.add(model.vocab.strings[key].lower())
        return words
    except Exception:  # pragma: no cover - review aid only
        return None


def ledger_hits(res: dict, system: str, values: list[str]) -> int:
    """How many reviewed false-positive values this system flags anywhere."""
    from scrubber import find_spans

    wanted = {v.strip().lower() for v in values if v.strip()}
    hit = set()
    for cid, sc in res["systems"][system].items():
        text = res["cases"][cid]["text"]
        spans = [(s["start"], s["end"]) for s in sc["spans"]]
        for v in wanted - hit:
            for s, e in find_spans(text, v):
                if any(a <= s and e <= b for a, b in spans) or \
                        any(text[a:b].strip().lower() == v for a, b in spans):
                    hit.add(v)
                    break
    return len(hit)


def cmd_score(args) -> None:
    sets_dir = Path(args.sets).expanduser()
    out = Path(args.out).expanduser()
    out.mkdir(parents=True, exist_ok=True)
    systems = [load_system(s) for s in args.system]
    results = score_run(sets_dir, systems, args.only.split(",") if args.only else None)
    meta = {}
    for name, path, _ in systems:
        mp = path / "meta.json"
        if mp.exists():
            meta[name] = json.loads(mp.read_text(encoding="utf-8"))
    names = [s[0] for s in systems]
    md = ["# Detection comparison", "",
          "Overlapping spans of one system are merged into one redaction before span verdicts. "
          "Rule: an item is hidden only if every letter and digit of every place it occurs is "
          "covered by a redaction. Names and addresses: each distinctive word is a place, "
          "honorifics are not. Other values: each occurrence of the whole value, minus a "
          "leading label such as https:// or API_KEY=. "
          "'typed' = hidden AND a span on it carries the same category (address and place count "
          "as the same).", ""]
    private = ["# Private review file - REAL personal data, never commit, never paste", ""]
    metrics: dict = {"systems": names, "sets": {}}
    vocab = None
    for sname, res in results.items():
        if not res["systems"]:
            continue
        real = sname in ("prompts", "docs", "salted")
        gold_cats = {gold_category(g["type"]) for c in res["cases"].values()
                     for g in c.get("must", []) + c.get("gold_spans", [])}
        md += [f"## {sname} ({len(res['cases'])} texts)", ""]
        m_set: dict = {}
        if sname == "latency":
            md += latency_lines(results, meta) + [""]
            continue
        if gold_cats:
            table, agg = recall_table(res, sname, by_lang=sname != "tab")
            md += ["### Recall", "", table, ""]
            m_set["recall"] = {s: {f"{k[0]}|{k[1]}": v for k, v in a.items()} for s, a in agg.items()}
        if not real and gold_cats:
            st_md, stats = span_table(res, gold_cats)
            md += ["### False positives", "", st_md, ""]
            m_set["spans"] = stats
            for s in names:
                if s not in res["systems"]:
                    continue
                leaks = leak_list(res, s)
                fps, extras = fp_list(res, s, gold_cats)
                md += [f"<details><summary>{s}: {len(leaks)} leaks, {len(fps)} false positives "
                       f"(on a must-not word, or on nothing labelled in a labelled category), "
                       f"{len(extras)} policy extras</summary>", "", "Leaks:", ""]
                md += [f"- {x}" for x in leaks] + ["", "False positives:", ""]
                md += [f"- {x}" for x in fps] + ["", "Policy extras:", ""]
                md += [f"- {x}" for x in extras] + ["", "</details>", ""]
        if sname == "tab":
            md += tab_section(res, names) + [""]
        if real:
            vocab = vocab if vocab is not None else _vocab()
            md_r, priv_r, m_real = real_section(res, sname, names, vocab, args.seed)
            md += md_r
            private += priv_r
            m_set["real"] = m_real
        metrics["sets"][sname] = m_set
    if any(s in results for s in ("prompts", "docs")):
        md += ledger_section(results, names)
    (out / "summary.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    (out / "metrics.json").write_text(json.dumps(metrics, indent=1, default=str) + "\n", encoding="utf-8")
    if len(private) > 2:
        p = out / "private-review.md"
        p.write_text("\n".join(private) + "\n", encoding="utf-8")
        os.chmod(p, 0o600)
        os.chmod(out / "metrics.json", 0o600)
    print(f"wrote {out / 'summary.md'}")


def tab_section(res: dict, names: list[str]) -> list[str]:
    lines = ["### TAB: PERSON", "",
             "| system | PERSON mentions hidden (/n) | PERSON-category spans on no annotation "
             "(occurrences) | distinct values | spans of other categories on no annotation |",
             "|---|---|---|---|---|"]
    for s in names:
        per_case = res["systems"].get(s)
        if not per_case:
            continue
        found = total = 0
        fp_occ = 0
        fp_vals = set()
        other = Counter()
        for cid, sc in per_case.items():
            for g in sc["gold"]:
                if g["cat"] == "PERSON":
                    total += 1
                    found += bool(g["hidden"])
            for sp in sc["spans"]:
                if sp["verdict"] == "unexplained":
                    if sp["cat"] == "PERSON":
                        fp_occ += 1
                        fp_vals.add(sp["text"].strip().lower())
                    else:
                        other[sp["cat"]] += 1
        oth = ", ".join(f"{k} {n}" for k, n in other.most_common(6)) or "0"
        lines.append(f"| {s} | {found}/{total} ({_pct(found, total)}) | {fp_occ} | {len(fp_vals)} | {oth} |")
    return lines


def real_section(res: dict, sname: str, names: list[str], vocab, seed: int):
    md = ["### Detections (counts and categories only)", "",
          "| system | spans | distinct values | letters and digits hidden | by category |",
          "|---|---|---|---|---|"]
    private = [f"## {sname}", ""]
    m: dict = {}
    for s in names:
        per_case = res["systems"].get(s)
        if not per_case:
            continue
        cats = Counter(sp["cat"] for sc in per_case.values() for sp in sc["spans"])
        distinct = {(sp["cat"], sp["text"].strip().lower()) for sc in per_case.values() for sp in sc["spans"]}
        chars = sum(sc["covered_chars"] for sc in per_case.values())
        md.append(f"| {s} | {sum(cats.values())} | {len(distinct)} | {chars:,} | "
                  + ", ".join(f"{k} {n}" for k, n in cats.most_common()) + " |")
        m[s] = {"spans": sum(cats.values()), "distinct": len(distinct), "chars": chars, "cats": dict(cats)}
    md.append("")
    rng = random.Random(seed)
    for x in names:
        for y in names:
            if x == y or x not in res["systems"] or y not in res["systems"]:
                continue
            if "QUON" not in (x, y):
                continue
            d = disagreement(res, x, y)
            total_only = sum(d["only"].values())
            md += [f"#### Flagged by {x}, untouched by {y}: {total_only} spans", "",
                   "By category: " + (", ".join(f"{k} {n}" for k, n in d["only"].most_common()) or "none"), ""]
            sample = rng.sample(d["examples"], min(40, len(d["examples"])))
            shapes = Counter(f"{sp['cat']} / {shape_class(sp['text'], vocab)}" for _, sp in sample)
            md += [f"Shape review of a random {len(sample)}:", ""]
            md += [f"- {k}: {n}" for k, n in shapes.most_common()] + [""]
            private += [f"### {x} only vs {y} (sample of {len(sample)})", ""]
            for cid, sp in sample:
                text = res["cases"][cid]["text"]
                ctx = text[max(0, sp["start"] - 40):sp["end"] + 40].replace("\n", " ")
                private.append(f"- {cid} {sp['cat']} {sp['text']!r} | …{ctx}…")
            private.append("")
            m[f"{x}_only_vs_{y}"] = dict(d["only"])
    return md, private, m


def ledger_section(results: dict, names: list[str]) -> list[str]:
    path = _realworld_dir() / "labels.json"
    if not path.exists():
        return []
    labels = json.loads(path.read_text(encoding="utf-8"))
    rows = [("prompts", "false_positives", "fixed prompt FPs"),
            ("prompts", "open_false_positives", "open prompt FPs"),
            ("docs", "doc_false_positives", "fixed document FPs"),
            ("docs", "doc_open_false_positives", "open document FPs")]
    md = ["## Reviewed false-positive ledger (labels.json)", "",
          "Values a human confirmed as false positives of QUON. QUON was tuned against the "
          "fixed ones, so this measures the other systems on QUON's known traps, not a neutral "
          "sample.", "",
          "| list | values | " + " | ".join(f"{s} flags" for s in names) + " |",
          "|---|---|" + "---|" * len(names)]
    for set_name, key, label in rows:
        values = labels.get(key, [])
        if set_name not in results or not values:
            continue
        cells = [str(ledger_hits(results[set_name], s, values)) if s in results[set_name]["systems"]
                 else "-" for s in names]
        md.append(f"| {label} | {len(values)} | " + " | ".join(cells) + " |")
    return md + [""]


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("sets")
    a.add_argument("--out", required=True)
    a.add_argument("--corpus-n", type=int, default=1500)
    a.add_argument("--tab")
    a.add_argument("--samples")
    a.add_argument("--samples-gold")
    a.add_argument("--realworld", action="store_true")
    a.set_defaults(func=cmd_sets)
    b = sub.add_parser("quon")
    b.add_argument("--sets", required=True)
    b.add_argument("--out", required=True)
    b.add_argument("--only")
    b.set_defaults(func=cmd_quon)
    c = sub.add_parser("score")
    c.add_argument("--sets", required=True)
    c.add_argument("--out", required=True)
    c.add_argument("--system", action="append", required=True)
    c.add_argument("--only")
    c.add_argument("--seed", type=int, default=20261214)
    c.set_defaults(func=cmd_score)
    args = ap.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
