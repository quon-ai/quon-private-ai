"""Identifiers the safety net reads by their shape or by their label.

Every value here is invented. Each case keeps the layout of a document
construction the net walked past: a VAT ID behind its label, a label joined by
PDF extraction or damaged by a scanner, an area code in parentheses, an IBAN
masked or without its country code, an IP address in a URL.
"""
from __future__ import annotations

import asyncio

import pytest

from fallback import detect_safety_net, iban_check_digits_ok
from models import ScrubOptions
from scrubber import find_spans, scrub

FOUND = [
    ("Registergericht Musterstadt HRB 1234 • USt-IdNr. DE 123456789 • Seite 2", "TAX_ID", "DE 123456789"),
    ("Sitz der Gesellschaft\nUSt-IDNr. LU12345678\n Geschäftsführung", "TAX_ID", "LU12345678"),
    ("Geschäftsführer: Max Muster USt-IdNr.: DE 123 456 789 www.example.de", "TAX_ID", "DE 123 456 789"),
    ("Musterfirma GmbH, Ust-IdNr.: ATU12345678 Steuer-Nr. folgt", "TAX_ID", "ATU12345678"),
    ("VAT No. GB 123 4567 89 on every invoice", "TAX_ID", "GB 123 4567 89"),
    ("Steuernummer 12 345 678 901 beim Finanzamt", "OTHER", "12 345 678 901"),
    ("UID-Nr.: ATU12345678 laut Rechnung", "TAX_ID", "ATU12345678"),
    ("VAT-ID: DE123456789", "TAX_ID", "DE123456789"),
    ("VAT Registration Number: GB 123 4567 89", "TAX_ID", "GB 123 4567 89"),
    ("VAT IDENTIFICATION NUMBER: DE123456789", "TAX_ID", "DE123456789"),
    ("KundenNr: 12345678 bitte angeben", "OTHER", "12345678"),
    ("KundenNummer: 12345678 bitte angeben", "OTHER", "12345678"),
    ("VertragsNr. 12345678 bitte angeben", "OTHER", "12345678"),
    ("Vorgangsnummer 2024 0815-Erstattung bitte angeben", "OTHER", "2024 0815"),
    ("Kundennummer AB 1234-Bonusprogramm", "OTHER", "AB 1234"),
    ("Kundennummer: 4711 0815Seite 1 von 3", "OTHER", "4711 0815Seite"),
    ("Daten\nKundenServicenummer: 86095742719 Tarif: Basis", "OTHER", "86095742719"),
    ("Kontakt\n?itgliedsnummer: AB 12345678-123-4567\nbei Fragen", "OTHER", "AB 12345678-123-4567"),
    ("Ihr persönlicher Ansprechpartner:\nTelefon\n( 711 )4567890\nMontag bis Freitag", "PHONE", "( 711 )4567890"),
    ("Ansprechpartner:\nService\n( 345 )678901\nZentrale", "PHONE", "( 345 )678901"),
    ("Telefon (030) 1234567 oder per Post", "PHONE", "(030) 1234567"),
    ("Bankverbindung\n89 3704 0044 0532 013000\n01.01.2025", "IBAN", "89 3704 0044 0532 013000"),
    ("abgebucht von Konto IBAN\nDE****370400440532**** mit dem Betrag", "IBAN", "DE****370400440532****"),
    ("Konto: DE89 **** **** **** **30 00 laut Auszug", "IBAN", "DE89 **** **** **** **30 00"),
    ("Konto: DE89 XXXX XXXX XXXX XX30 00 laut Auszug", "IBAN", "DE89 XXXX XXXX XXXX XX30 00"),
    ("Konto: DE89 3704 •••• •••• ••30 00 laut Auszug", "IBAN", "DE89 3704 •••• •••• ••30 00"),
    ("Die Website ist unter http://203.0.113.45:8443/ erreichbar.", "INTERNAL_URL", "203.0.113.45:8443/"),
    ("Der Server hört auf 198.51.100.7:5432 und sonst nichts", "INTERNAL_URL", "198.51.100.7:5432"),
    ("IP-Adresse 192.0.2.10 im Büro", "INTERNAL_URL", "192.0.2.10"),
    ("IP-Adressen: 192.0.2.11 und mehr", "INTERNAL_URL", "192.0.2.11"),
    ("IP Adresse 192.0.2.12 im Büro", "INTERNAL_URL", "192.0.2.12"),
    ("IP: 203.0.113.5, 203.0.113.6 im Netz", "INTERNAL_URL", "203.0.113.6"),
    ("Server 203.0.113.5:22 und 203.0.113.6", "INTERNAL_URL", "203.0.113.6"),
    ("Die IP lautet 203.0.113.7", "INTERNAL_URL", "203.0.113.7"),
    ("IP-Adressen: 203.0.113.5, 203.0.113.6 und 203.0.113.8", "INTERNAL_URL", "203.0.113.8"),
    ("Bankverbindung 89 3704 0044 0532 0130 00 1.234,56 EUR", "IBAN", "89 3704 0044 0532 0130 00"),
    ("Buchung 89 3704 0044 0532 0130 00 15.03.2025", "IBAN", "89 3704 0044 0532 0130 00"),
    ("Konto 2 89 3704 0044 0532 0130 00 laut Auszug", "IBAN", "89 3704 0044 0532 0130 00"),
    ("Überweisung auf 89370400440532013000 erfolgt", "IBAN", "89370400440532013000"),
    ("Karte XX12 **** **** 3456 belastet", "OTHER", "XX12 **** **** 3456"),
]


@pytest.mark.parametrize(("text", "kind", "value"), FOUND)
def test_the_net_finds_the_identifier(text, kind, value):
    found = {d["value"] for d in detect_safety_net(text) if d["type"] == kind}
    assert value in found, found


@pytest.mark.parametrize(("text", "kind", "value"), FOUND)
def test_the_identifier_is_redacted(text, kind, value):
    result = asyncio.run(scrub(text, ScrubOptions(language="de")))
    assert value not in result.scrubbed, result.scrubbed


@pytest.mark.parametrize(
    ("text", "kind"),
    [
        ("Version 3.2.1.4 ist raus", "INTERNAL_URL"),
        ("Siehe Abschnitt 1.2.3.4 im Handbuch", "INTERNAL_URL"),
        ("Läuft lokal unter http://127.0.0.1:8000/health", "INTERNAL_URL"),
        ("Der Dienst bindet 0.0.0.0:8000", "INTERNAL_URL"),
        ("Abgedruckt in NJW (2019) 1234 und später", "PHONE"),
        ("Abgedruckt in NJW ( 2019 ) 1234 und später", "PHONE"),
        ("Fußnote (12) 345 im Text", "PHONE"),
        ("Position (10) 1250000 Stück", "PHONE"),
        ("Net loss (2345) 1890 compared to last year", "PHONE"),
        ("Tabelle (100) 250000 Einheiten", "PHONE"),
        ("UID 1000 hat keinen Zugriff", "TAX_ID"),
        ("Version 10.0.0.1:2 ist veraltet", "INTERNAL_URL"),
        ("Version 3.2.1.4 und Version 3.2.1.5", "INTERNAL_URL"),
        ("Die IP lautet 127.0.0.1", "INTERNAL_URL"),
        ("Karte XX12 **** **** 3456 belastet", "IBAN"),
        ("Zeile 12 3456 7890 1234 5678 91 2024 77", "IBAN"),
        ("USt 19 % auf alle Posten", "OTHER"),
        ("VAT 20 % included", "OTHER"),
        ("die rechnungsnummer folgt per Post", "OTHER"),
        ("Sendung 12 3456 7890 1234 5678 91 ist unterwegs", "IBAN"),
        ("IBAN DE** **** **** **** **** **", "IBAN"),
    ],
)
def test_the_net_leaves_the_lookalike(text, kind):
    assert [d["value"] for d in detect_safety_net(text) if d["type"] == kind] == []


@pytest.mark.parametrize(
    ("text", "value"),
    [
        ("Kundennummer: 4711 KV-Nummer: 12", "4711"),
        ("KundenServicenummer: 86095742719 KV-Versichertennummer: Ja", "86095742719"),
        ("Kennzeichen B-XY 1234 zugelassen", "B-XY 1234"),
        ("Aktenzeichen 12 O 345/24 vom Landgericht", "12 O 345/24"),
    ],
)
def test_an_identifier_ends_before_the_next_label(text, value):
    assert [d["value"] for d in detect_safety_net(text) if d["type"] == "OTHER"][0] == value


def test_every_labelled_identifier_can_be_placed_in_its_text():
    """The scrubber replaces a value only where it begins and ends on a word
    boundary. A value cut inside a word is dropped, and the identifier stays
    readable, so every value the label rule emits must be one it can place."""
    labels = ["Kundennummer", "Vorgangsnummer", "KundenNr", "USt-IdNr.", "Kennzeichen",
              "Aktenzeichen", "Nr.", "Policy", "?itgliedsnummer"]  # fmt: skip
    separators = [" ", ": ", ". ", " - "]
    values = ["4711", "AB 1234", "2024 0815", "B-XY 1234", "12 O 345/24", "DE 123 456 789", "12. 345. 678"]
    tails = ["", " bitte", "-Erstattung", "Seite 1", " KV-Nummer: 12", ". BGH", "/2024", "-", "Halter",
             " 0815Seite", "Ä-Bereich"]  # fmt: skip
    unplaced = []
    for label in labels:
        for sep in separators:
            for value in values:
                for tail in tails:
                    text = f"{label}{sep}{value}{tail} und weiter"
                    for d in detect_safety_net(text):
                        if d["type"] in ("OTHER", "TAX_ID") and not find_spans(text, d["value"]):
                            unplaced.append((text, d["value"]))
    assert unplaced == []


def test_an_iban_on_the_allow_list_stays_readable_with_its_country_code_apart():
    iban = "DE89 3704 0044 0532 0130 00"
    for text in (
        f"Firmen-IBAN {iban}\nLand DE\nNummer 89 3704 0044 0532 0130 00\n",
        f"Firmen-IBAN {iban}, im Formular DE 89 3704 0044 0532 0130 00.",
    ):
        options = ScrubOptions(language="de", use_llm=False, never_redact=[iban])
        assert asyncio.run(scrub(text, options)).scrubbed == text


def test_iban_check_digits():
    assert iban_check_digits_ok("DE89 3704 0044 0532 0130 00")
    assert not iban_check_digits_ok("DE89 3704 0044 0532 0130 01")
    assert not iban_check_digits_ok("DE89")
