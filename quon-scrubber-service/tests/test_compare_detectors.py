"""The comparison harness scores every detector with one rule; these pin it."""

from __future__ import annotations

import pytest

from compare_detectors import category_of, score_case
from stress_set import KINDS, STRESS_CASES


def _case(text, must=(), must_not=(), may=()):
    return {"id": "t", "text": text, "must": [{"value": v, "type": t} for v, t in must],
            "must_not": list(must_not), "may": list(may), "gold_spans": []}


def _span(text, part, type_="PERSON", nth=0):
    start = -1
    for _ in range(nth + 1):
        start = text.index(part, start + 1)
    return {"start": start, "end": start + len(part), "type": type_}


def test_stress_cases_are_well_formed():
    ids = [c["id"] for c in STRESS_CASES]
    assert len(ids) == len(set(ids))
    for c in STRESS_CASES:
        assert c["kind"] in KINDS
        values = ([m["value"] for m in c["must_anonymize"]] + c["must_not_anonymize"]
                  + c["may_anonymize"])
        missing = [v for v in values if v not in c["input"]]
        assert not missing, (c["id"], missing)


def test_a_partly_covered_identifier_is_a_leak():
    text = "Steuer-ID: 67 370 597 990"
    case = _case(text, must=[("67 370 597 990", "TAX_ID")])
    clipped = score_case(case, [_span(text, "67 370 597", "PHONE")], "quon")
    whole = score_case(case, [_span(text, "67 370 597 990", "TAX_ID")], "quon")
    assert clipped["gold"][0]["hidden"] is False
    assert whole["gold"][0]["hidden"] is True


def test_an_honorific_left_in_clear_is_not_a_leak():
    text = "Befund von Dr. med. Stefan Weber."
    case = _case(text, must=[("Dr. med. Stefan Weber", "PERSON")])
    result = score_case(case, [_span(text, "Stefan Weber")], "quon")
    assert result["gold"][0]["hidden"] is True


def test_every_occurrence_of_a_name_word_must_be_covered():
    text = "Anna Becker schreibt. Gruß, Becker"
    case = _case(text, must=[("Anna Becker", "PERSON")])
    result = score_case(case, [_span(text, "Anna Becker")], "quon")
    assert result["gold"][0]["hidden"] is False


def test_ocr_digits_inside_a_name_still_count():
    text = "Sehr geehrte Frau Ha1verson,"
    case = _case(text, must=[("Ha1verson", "PERSON")])
    assert score_case(case, [], "quon")["gold"][0]["hidden"] is False
    assert score_case(case, [_span(text, "Ha1verson")], "quon")["gold"][0]["hidden"] is True


def test_a_url_scheme_left_in_clear_is_not_a_leak():
    text = "Siehe https://wiki.intern.example/hr"
    case = _case(text, must=[("https://wiki.intern.example/hr", "INTERNAL_URL")])
    result = score_case(case, [_span(text, "wiki.intern.example/hr", "INTERNAL_URL")], "quon")
    assert result["gold"][0]["hidden"] is True


def test_span_verdicts():
    text = "Lena Graf trifft Siemens in Boston am 3. Mai, Rechnung 4471."
    case = _case(text, must=[("Lena Graf", "PERSON")], must_not=["Boston"], may=["4471"])
    spans = [_span(text, "Lena Graf"), _span(text, "Boston", "ADDRESS"),
             _span(text, "4471", "TAX_ID"), _span(text, "Siemens", "PERSON")]
    verdicts = {s["text"]: s["verdict"] for s in score_case(case, spans, "quon")["spans"]}
    assert verdicts == {"Lena Graf": "tp", "Boston": "fp_must_not", "4471": "neutral",
                        "Siemens": "unexplained"}


def test_overlapping_spans_count_as_one_redaction():
    text = "Lieferung an Hauptstraße 42, 10115 Berlin."
    case = _case(text, must_not=["Hauptstraße 42"])
    spans = [_span(text, "Hauptstraße 42, 10115 Berlin", "ADDRESS"),
             _span(text, "Hauptstraße 42", "ADDRESS"), _span(text, "10115 Berlin", "ADDRESS"),
             _span(text, ",", "ADDRESS")]
    assert [s["verdict"] for s in score_case(case, spans, "quon")["spans"]] == ["fp_must_not"]


def test_a_name_word_inside_a_must_not_value_is_not_a_place():
    text = "Stefan Zimmermann arbeitet bei der Peter Zimmermann GmbH."
    case = _case(text, must=[("Stefan Zimmermann", "PERSON")],
                 must_not=["Peter Zimmermann GmbH"])
    result = score_case(case, [_span(text, "Stefan Zimmermann")], "quon")
    assert result["gold"][0]["hidden"] is True


def test_a_field_word_before_a_number_is_not_part_of_it():
    text = "Patientenakte MRN 5991072"
    case = _case(text, must=[("MRN 5991072", "INSURANCE_ID")])
    result = score_case(case, [_span(text, "5991072", "INSURANCE_ID")], "quon")
    assert result["gold"][0]["hidden"] is True


@pytest.mark.parametrize(
    ("span", "expected"),
    [
        ({"type": "MISC", "raw": "B-PERSON_IDENTIFIER"}, "ID"),
        ({"type": "LOCATION", "raw": "B-POSTAL_ADDRESS"}, "ADDRESS"),
        ({"type": "PHONE"}, "PHONE"),
        ({"type": "ORGANIZATION", "raw": "I-ORGANIZATION_NAME"}, "ORG"),
        ({"type": "SOMETHING_NEW"}, "OTHER"),
    ],
)
def test_guardrail_labels_map_to_shared_categories(span, expected):
    assert category_of(span, "guardrail") == expected


def test_a_lowercase_filler_word_is_not_a_place_but_ocr_damage_is():
    text = "Yasemin auch Schlauchin; Mr. Desmond 0yelowo"
    case = _case(text, must=[("Yasemin auch Schlauchin", "PERSON"),
                             ("Desmond 0yelowo", "PERSON")])
    spans = [_span(text, "Yasemin"), _span(text, "Schlauchin"), _span(text, "Desmond")]
    hidden = [g["hidden"] for g in score_case(case, spans, "quon")["gold"]]
    assert hidden == [True, False]
