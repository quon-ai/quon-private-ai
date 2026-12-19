"""Spellings of a detected number that no detector reports, and IBANs whose
blanks are no-break spaces or tabs. All values are synthetic; the KVNR and the
pension insurance number carry valid check digits."""

from __future__ import annotations

import asyncio

import pytest

from config import settings
from fallback import detect_safety_net
from models import ScrubOptions
from scrubber import _other_spellings_of_numbers, pseudonymize, scrub

_IBAN = "DE89 3704 0044 0532 0130 00"
_KVNR = "T803541721"
_PENSION = "12 150385 M 526"


def _scrub(text: str, **options):
    return asyncio.run(
        scrub(text, ScrubOptions(language="de", use_llm=False, placeholder_style="indexed", **options))
    )


def _found(etype: str, detected: str, text: str) -> list[str]:
    dets = [{"type": etype, "value": detected, "score": 0.9}]
    return [d["value"] for d in _other_spellings_of_numbers(text, dets)]


# --- The search ----------------------------------------------------------------


@pytest.mark.parametrize(
    "etype,detected,text,expected",
    [
        ("INSURANCE_ID", _PENSION, f"RV-Nr. {_PENSION}, im Formular 12150385M526.", ["12150385M526"]),
        ("INSURANCE_ID", _KVNR, f"Nummer {_KVNR}, auf der Karte T 803541721.", ["T 803541721"]),
        ("IBAN", _IBAN, f"{_IBAN}, im Formular DE 89 3704 0044 0532 0130 00.", ["DE 89 3704 0044 0532 0130 00"]),
        ("IBAN", _IBAN, "klein: de89-3704-0044-0532-0130-00", ["de89-3704-0044-0532-0130-00"]),
        ("IBAN", _IBAN, "Konto DE89 3704 0044\n0532 0130 00 bitte", ["DE89 3704 0044\n0532 0130 00"]),
        ("PHONE", "0171 2468013", "Fax (0171) 246 80 13.", ["0171) 246 80 13"]),
        ("PHONE", "+49 171 2468013", "mobil +49/171/246.80.13", ["+49/171/246.80.13"]),
        ("PHONE", "0171 2468013", "Tel. 0171 / 2468013, sonst 030 1234567", ["0171 / 2468013"]),
    ],
)
def test_another_spelling_of_a_detected_number_is_found(etype, detected, text, expected):
    assert _found(etype, detected, text) == expected


@pytest.mark.parametrize(
    "etype,detected,text",
    [
        # Part of a longer number or a word, also across a separator.
        ("PHONE", "0171 2468013", "Konto 901712468013 und 0171 24680139."),
        ("IBAN", _IBAN, "XDE89370400440532013000"),
        ("PHONE", "030 1234567", "Konto-Nr. 030-1234567-00"),
        ("PHONE", "0171 2468013", "ID 0171.2468013.7"),
        ("PHONE", "123456789", "Summe 123.456.789,00 EUR"),
        # Gaps that are no separator, too long, too many or across a line.
        ("PHONE", "0171 2468013", "0171, 2468013"),
        ("PHONE", "0171 2468013", "0171    2468013"),
        ("INSURANCE_ID", _PENSION, "12-150385-M-526"),
        ("INSURANCE_ID", "12345678", "Seite 1 2 3 4 5 6 7 8"),
        ("PHONE", "123456789", "1.2.3.4.5.6.7.8.9"),
        ("PHONE", "1203202414", "am 12.03.2024 14 Uhr"),
        ("PHONE", "0221 1234567", "0221\n1234567 Stück"),
        ("INSURANCE_ID", _PENSION, "12 150385\nM 526"),
        # Keys too short to say anything, and phone claims carrying a label.
        ("PHONE", "112", "Notruf 1 1 2"),
        ("PHONE", "1234567", "Betrag 1.234.567"),
        ("PHONE", "Tel. 0171 2468013", "sonst 01712468013"),
        ("INSURANCE_ID", "VN-1234", "VN 1234"),
        # The spelling that was detected is already placed.
        ("PHONE", "0171 2468013", "nur 0171 2468013"),
    ],
)
def test_no_spelling_is_found_where_none_is(etype, detected, text):
    assert _found(etype, detected, text) == []


def test_a_found_spelling_shares_the_placeholder_of_its_number():
    text = f"RV-Nr. {_PENSION}, im Formular 12150385M526."
    dets = [{"type": "INSURANCE_ID", "value": _PENSION, "score": 0.9}]
    dets = dets + _other_spellings_of_numbers(text, dets)
    scrubbed, entities = pseudonymize(text, dets, ScrubOptions(placeholder_style="indexed"))
    assert scrubbed == "RV-Nr. [INSID_1], im Formular [INSID_1]."
    assert [(e.value, e.spellings) for e in entities] == [(_PENSION, ["12150385M526"])]


# --- In scrub --------------------------------------------------------------------


@pytest.mark.parametrize(
    "text,readable",
    [
        (f"Versichertennummer {_KVNR}, auf der Karte steht T 803541721.", ["T 803541721"]),
        (f"Konto {_IBAN}, im Formular DE 89 3704 0044 0532 0130 00.", ["DE 89 3704"]),
    ],
)
def test_scrub_redacts_a_spelling_no_detector_reports(text, readable):
    result = _scrub(text)
    for value in readable:
        assert value not in result.scrubbed, result.scrubbed
    placeholder = result.entities[0].placeholder
    assert result.scrubbed.count(placeholder) == 2, result.scrubbed


def test_the_spelling_search_can_be_switched_off(monkeypatch):
    monkeypatch.setattr(settings, "number_spelling_propagation", False)
    assert "T 803541721" in _scrub(f"Nummer {_KVNR}, Karte T 803541721.").scrubbed


def test_a_number_on_the_allow_list_keeps_its_other_spellings():
    text = f"Firmen-IBAN {_IBAN}, im Formular DE 89 3704 0044 0532 0130 00."
    assert _scrub(text, never_redact=[_IBAN]).scrubbed == text


def test_a_spelling_on_the_allow_list_stays_readable():
    text = f"Konto {_IBAN}, im Formular DE 89 3704 0044 0532 0130 00."
    spelling = "DE 89 3704 0044 0532 0130 00"
    assert _scrub(text, never_redact=[spelling]).scrubbed == f"Konto [IBAN_1], im Formular {spelling}."


def test_a_type_switched_off_is_not_searched_for():
    text = f"Konto {_IBAN}, im Formular DE 89 3704 0044 0532 0130 00."
    assert _scrub(text, disabled_types=["IBAN"]).scrubbed == text


# --- IBANs between other blanks ------------------------------------------------


@pytest.mark.parametrize("blank", [" ", " ", " ", " ", "\t"])
def test_scrub_redacts_an_iban_whose_blanks_are_not_spaces(blank):
    iban = _IBAN.replace(" ", blank)
    result = _scrub(f"Konto {iban} bitte.")
    assert result.scrubbed == "Konto [IBAN_1] bitte.", repr(result.scrubbed)
    assert [e.value for e in result.entities] == [iban]


def test_the_net_alone_redacts_an_iban_between_no_break_spaces(monkeypatch):
    monkeypatch.setattr(settings, "ner_enabled", False)
    iban = _IBAN.replace(" ", " ")
    result = _scrub(f"Konto {iban} bitte.")
    assert result.metadata.fallback_mode
    assert result.scrubbed == "Konto [IBAN_1] bitte.", repr(result.scrubbed)


@pytest.mark.parametrize(
    "row,phone",
    [
        ("Lena Krause\t030 1234567\t0171 2468013\n", "030 1234567"),
        ("Lena Krause\t030 1234567\t0171 2468013\n", "0171 2468013"),
        ("Kontakt\t0171 2468013\t12.03.2024\n", "0171 2468013"),
        ("Musterstraße 12\t0171 2468013\n", "0171 2468013"),
    ],
)
def test_the_net_alone_reads_a_tab_as_the_end_of_a_cell(monkeypatch, row, phone):
    # A tab read as a blank joins a number to the next cell, the joined
    # candidate fails the phone or IBAN check, and the number stays readable.
    monkeypatch.setattr(settings, "ner_enabled", False)
    result = _scrub(row)
    assert result.metadata.fallback_mode
    assert phone not in result.scrubbed, repr(result.scrubbed)


def test_a_phone_beside_a_number_cell_keeps_one_placeholder_and_the_cell():
    result = _scrub("Lena Krause\t030 1234567\t42\nRückruf unter 030 1234567.")
    assert result.scrubbed.endswith("\t[PHONE_1]\t42\nRückruf unter [PHONE_1]."), repr(result.scrubbed)


@pytest.mark.parametrize("ner_on", [True, False])
def test_an_iban_cell_beside_other_cells_is_cut_at_the_tab(monkeypatch, ner_on):
    monkeypatch.setattr(settings, "ner_enabled", ner_on)
    row = f"AB12\t{_IBAN}\t2024\tCOBADEFFXXX"
    assert [d["value"] for d in detect_safety_net(row) if d["type"] == "IBAN"] == [_IBAN]
    assert "\t[IBAN_1]\t2024\t" in _scrub(row).scrubbed


# --- Time ----------------------------------------------------------------------

#: Texts that make the search check one key at many places, or read the text
#: for many keys.
_SPELLING_RUNS = {
    "one digit and a blank": lambda n: ("1 " * (n // 2), ["111111111"]),
    "the start of the number in every group": lambda n: ("0171 246801 " * (n // 12), ["0171 2468013"]),
    "a different number in every group": lambda n: (
        "".join(f"Tel. 0171 {i:07d}, " for i in range(n // 20)),
        [f"0171{i:07d}" for i in range(n // 20)],
    ),
}


def test_the_spelling_search_takes_time_in_proportion_to_the_text():
    """Sixteen times the text may take sixteen times as long; the square would
    be 256. The square only shows once the text is long, so the texts are
    longer than in the net's test and the limit is twice the linear ratio.
    CPU time of this thread, best of five."""
    import time

    def fastest(text: str, dets: list[dict]) -> float:
        best = float("inf")
        for _ in range(5):
            started = time.thread_time()
            _other_spellings_of_numbers(text, dets)
            best = min(best, time.thread_time() - started)
        return best

    for name, make in _SPELLING_RUNS.items():
        (short_text, short_values), (long_text, long_values) = make(4000), make(64000)
        short = fastest(short_text, [{"type": "PHONE", "value": v, "score": 0.9} for v in short_values])
        long = fastest(long_text, [{"type": "PHONE", "value": v, "score": 0.9} for v in long_values])
        assert long / short < 32, f"{name}: {short * 1000:.2f} ms for 4,000 characters, {long * 1000:.2f} ms for 64,000"
