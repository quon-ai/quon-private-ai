"""Regression tests for the deterministic safety net (fallback.py)."""

from __future__ import annotations

from fallback import detect_safety_net

# --- Real-document regressions -------------------------------------------------
# All four come from scanned paperwork. Each is a rule that worked on
# single-line prose and broke on the layout real documents have.


def test_labelled_identifier_does_not_run_past_the_line_end():
    """On a form, "\\s" let the value group swallow the newline AND the first letter
    of the next line's label: "Angebots-Nr.: 20240110" captured "20240110\\nK",
    a span that no longer matches cleanly and is dropped - so the identifier
    silently stayed in the clear while the one below it appeared to work."""
    text = "Angebots-Nr.: 20240110\nKunden-Nr.: 10023\nSeite: 1 von 3"
    values = {d["value"] for d in detect_safety_net(text)}
    assert "20240110" in values
    assert "10023" in values
    assert not any("\n" in v for v in values), f"span crossed a line: {values}"


def test_postcode_city_does_not_match_across_a_line_break():
    """A 5-digit CUSTOMER NUMBER at the end of one line matched the capitalised
    first word of the next as "PLZ Stadt": "10023\\nSeite" was redacted as an
    ADDRESS, mislabelling the number and swallowing "Seite"."""
    text = "Kunden-Nr.: 10023\nSeite: 1 von 3"
    addresses = [d["value"] for d in detect_safety_net(text) if d["type"] == "ADDRESS"]
    assert addresses == [], f"postcode rule crossed a line: {addresses}"
    # ...while a real address on one line still works.
    ok = [d["value"] for d in detect_safety_net("16999 Hohen Talbach") if d["type"] == "ADDRESS"]
    assert ok == ["16999 Hohen Talbach"]


def test_ocr_split_email_is_detected():
    """PDF extraction splits the last dot: "service@pension-services. de". Presidio
    requires \\S throughout, so every address on a scanned letterhead leaked."""
    for text, want in (
        ("AN service@pension-services. de", "service@pension-services. de"),
        ("info@nuernberger. de", "info@nuernberger. de"),
        ("Mail an support @ firma . de bitte.", "support @ firma . de"),
    ):
        got = [d["value"] for d in detect_safety_net(text) if d["type"] == "EMAIL"]
        assert want in got, f"{text!r} -> {got}"


def test_ocr_split_email_does_not_eat_the_next_sentence():
    """The guard that keeps the above from matching prose: a German sentence
    capitalises, so the TLD must be lowercase or "Der" becomes a domain."""
    for text in (
        "Schreib an a@b. Der Termin steht fest.",
        "Das war es. Der neue Satz beginnt hier.",
        "kontakt@firma.\nDer Rest folgt.",
    ):
        got = [d["value"] for d in detect_safety_net(text) if d["type"] == "EMAIL"]
        assert got == [], f"{text!r} -> {got}"


def test_an_email_ends_where_the_sentence_does():
    """A message typed in lowercase gives the lowercase-TLD guard nothing to
    read: the first word of the next sentence looked like a split TLD, and the
    placeholder replaced the full stop and that word along with the address."""
    for text, want in (
        ("the invoice goes to r.baker@fennimore.example. mark it paid in april.",
         ["r.baker@fennimore.example"]),
        ("schreib an jonas.kramer@example.org. danach geht es weiter.",
         ["jonas.kramer@example.org"]),
        ("send it to bob@example.co.uk. thanks", ["bob@example.co.uk"]),
        ("hans@firma.intern. es ist dringend", ["hans@firma.intern"]),
    ):
        got = [d["value"] for d in detect_safety_net(text) if d["type"] == "EMAIL"]
        assert got == want, f"{text!r} -> {got}"


def test_the_address_after_a_trimmed_one_is_still_found():
    """The word cut off a match can be the local part of the next address."""
    text = "a.lind@talbach.example. info@nordlicht.example antwortet schneller"
    got = [d["value"] for d in detect_safety_net(text) if d["type"] == "EMAIL"]
    assert got == ["a.lind@talbach.example", "info@nordlicht.example"]


def test_a_split_email_stays_whole():
    """Only an address that is complete and written without spaces is cut at
    the gap. "corn" is no TLD, but it is what a scanner makes of "com". And a
    scanner that spaced one dot may have spaced the next: ".koeln" is a TLD,
    so a cut behind it would leave the real ending readable."""
    for text, want in (
        ("info@firma-talbach. corn", "info@firma-talbach. corn"),
        ("kontakt@stadtwerke-talbach. koeln bitte", "kontakt@stadtwerke-talbach. koeln"),
        ("info@stadtwerke-talbach. koeln. de", "info@stadtwerke-talbach. koeln. de"),
        ("a.lind@ mail. talbach. example", "a.lind@ mail. talbach. example"),
        ("kontakt@example. org. danach kommt mehr", "kontakt@example. org. danach"),
        # More than one label behind the gap can be the rest of the host.
        ("a.lind@mail.corp. talbach.example", "a.lind@mail.corp. talbach.example"),
    ):
        got = [d["value"] for d in detect_safety_net(text) if d["type"] == "EMAIL"]
        assert got == [want], f"{text!r} -> {got}"


def test_an_email_match_costs_two_lookups(monkeypatch):
    """One request holds the event loop while the net runs. A lookup for every
    dot of a match grows with the square of its length. The recogniser checks
    its match once; the first spaced dot decides the cut, so the cut needs one
    short lookup however long the match is."""
    import fallback

    real = fallback._get_suffix_extract()
    calls = []

    def counting(domain):
        calls.append(domain)
        return real(domain)

    monkeypatch.setattr(fallback, "_get_suffix_extract", lambda: counting)
    address = "a.lind@" + "mail." * 400 + "talbach.example"
    got = [d["value"] for d in detect_safety_net(address + ". mark it paid") if d["type"] == "EMAIL"]
    assert got == [address]
    check, cut = calls
    assert check == address and cut.count(".") < 6

    # More than one label behind the gap: kept whole, and the cut looks nothing
    # up. What is left is the recogniser's check of the address without gaps.
    calls.clear()
    for text in ("a.lind@talbach.example" + ". b" * 3000 + ". de", "a.lind@talbach" + ". b" * 3000 + ". de"):
        got = [d["value"] for d in detect_safety_net(text) if d["type"] == "EMAIL"]
        assert got == [text]
    assert calls == ["a.lind@talbach.example"]


def test_a_labelled_identifier_ends_before_the_full_stop():
    """The identifier class contains the dot, for "12.345.678". At the end of a
    sentence that captured the full stop, and a capitalised token behind it
    came along as a continuation: "4711. BGH"."""
    for text, want in (
        ("Vers.-Nr. A123456789. Anschrift: Zum Steinbruch 14a", "A123456789"),
        ("Kundennummer 4711. BGH hat entschieden.", "4711"),
        ("Vertragsnummer V-2024-0815. AGB gelten.", "V-2024-0815"),
        ("Aktenzeichen 12 O 345/24.", "12 O 345/24"),
        ("Kennzeichen B-XY 1234. danach mehr", "B-XY 1234"),
        ("Kundennummer 12.345.678. Danach mehr.", "12.345.678"),
    ):
        got = [d["value"] for d in detect_safety_net(text) if d["type"] == "OTHER"]
        assert got == [want], f"{text!r} -> {got}"


def test_a_scanned_identifier_keeps_the_groups_behind_a_spaced_dot():
    """A scanner writes "12.345.678" as "12. 345. 678". The dot ends a group,
    but a digit behind it is the rest of the number, and cutting at the first
    dot would hide "12" and leave the rest readable."""
    for text, want in (
        ("Kundennummer 12. 345. 678 bitte angeben", "12. 345. 678"),
        ("Kundennummer 1. 234. 567 bitte angeben", "1. 234. 567"),
        # A pension insurance number ends in its serial and check digit.
        ("Versicherungsnummer 12. 345678 J 003", "12. 345678 J 003"),
        ("Steuernummer 21. 815. 08150.", "21. 815. 08150"),
        ("Policy: 12.34. 56", "12.34. 56"),
        ("Kundennummer A-12. B-34 bitte angeben", "A-12. B-34"),
        ("Kundennummer AB12. CD34 bitte angeben", "AB12. CD34"),
    ):
        got = [d["value"] for d in detect_safety_net(text) if d["type"] == "OTHER"]
        assert got == [want], f"{text!r} -> {got}"
    # One character and a full stop is the end of a sentence, not an identifier.
    assert not [d for d in detect_safety_net("Siehe Mitgliedsnummer 7. Danach mehr.") if d["type"] == "OTHER"]


def test_an_internal_url_ends_before_the_sentence_punctuation():
    """The path runs to the next space, which takes the full stop, the comma
    or the closing bracket of the sentence with it. A bracket the URL opened
    itself belongs to the URL."""
    for text, want in (
        ("Steht unter wiki.intern.example/handbuch. Danach mehr.", "wiki.intern.example/handbuch"),
        ("Siehe (wiki.intern.example/handbuch) und dann", "wiki.intern.example/handbuch"),
        ("unter git.corp.example/repo/42?tab=1, danach", "git.corp.example/repo/42?tab=1"),
        ("siehe wiki.intern.example/seite_(alt). danach", "wiki.intern.example/seite_(alt)"),
    ):
        got = [d["value"] for d in detect_safety_net(text) if d["type"] == "INTERNAL_URL"]
        assert got == [want], f"{text!r} -> {got}"


def test_a_secret_keeps_its_last_character():
    """A full stop can be the last character of a password. The value of a
    secret assignment is taken as written."""
    got = [d["value"] for d in detect_safety_net("PASSWORD=hunter22tiger. danach") if d["type"] == "CREDENTIAL"]
    assert got == ["hunter22tiger."]


def test_labelled_identifier_beats_a_postcode_guess():
    """PDF extraction of a two-column form merges the columns onto one line:
    "Kunden-Nr.: 10023 Seite: 1 von 3". The postcode branch then read "10023
    Seite" as PLZ+city - mislabelling the customer number AND swallowing the word
    "Seite". Making the rules line-local fixed the newline version of this; an
    explicit label must also beat a shape guess on the same line."""
    got = detect_safety_net("Kunden-Nr.: 10023 Seite: 1 von 3")
    assert [(d["type"], d["value"]) for d in got] == [("OTHER", "10023")]


def test_street_line_is_found_via_the_postcode_anchor():
    """The street-suffix list is a vocabulary and German street names run out of
    it: "Am Dünenwald 60" ends in "-wald", so the city line was redacted while the
    street line survived - a half-removed address. Anchoring on a CONFIRMED
    "PLZ Stadt" needs no street vocabulary at all."""
    for text, street in (
        ("Anschrift:\n„Oysterhüs“ Am Dünenwald 60, 18551 Glowe", "Am Dünenwald 60"),
        ("Julia Talberg\nDünenwald 60\n18551 Glowe", "Dünenwald 60"),
    ):
        addrs = [d["value"] for d in detect_safety_net(text) if d["type"] == "ADDRESS"]
        assert street in addrs, f"{text!r} -> {addrs}"


def test_a_label_elsewhere_in_the_text_does_not_claim_the_street_line():
    """A label claims a position in the text. The street line is searched in
    the two lines in front of the postcode, and its position there counts
    from the start of the line. Compared without the offset, a label in the
    first lines of the text claimed a street further down: the town was
    hidden and the street stayed readable."""
    text = "Kundennummer ABC-12345-XYZ\n" + "Text ohne Bezug. " * 3 + "\nAm Dünenwald 60\n16999 Talbach"
    got = {(d["type"], d["value"]) for d in detect_safety_net(text)}
    assert {("ADDRESS", "Am Dünenwald 60"), ("ADDRESS", "16999 Talbach"), ("OTHER", "ABC-12345-XYZ")} <= got
    # A label on the line itself still wins, wherever the line sits.
    for lead in ("", "Die Unterlagen liegen bei. " * 6 + "\n"):
        got = [(d["type"], d["value"]) for d in detect_safety_net(lead + "Kunden-Nr.: 10023 Seite: 1 von 3")]
        assert got == [("OTHER", "10023")], lead


def test_the_lines_in_front_of_a_postcode_carry_their_position():
    """A position that is off by one is still inside the street most of the
    time, so the leak test above does not see it. Here every line must be the
    text at the position it reports."""
    import random

    import fallback

    rng = random.Random(24)
    parts = ["Am Dünenwald 60", "16999 Talbach", "\n", "\n", "\r\n", " ", ", ", "Text ohne Bezug. ", "x" * 70, ""]
    several = 0
    for _ in range(2000):
        text = "".join(rng.choices(parts, k=rng.choice((1, 3, 6, 12))))
        at = rng.randint(0, len(text))
        lines = fallback._lines_in_front_of(text, at)
        assert 1 <= len(lines) <= 2
        for start, line in lines:
            assert text[start : start + len(line)] == line, (text, at)
            assert "\n" not in line
        assert lines[-1][0] + len(lines[-1][1]) == at
        if len(lines) == 2:
            several += 1
            assert text[lines[1][0] - 1] == "\n" and lines[0][0] + len(lines[0][1]) == lines[1][0] - 1
    assert several > 500


def test_postcode_anchor_does_not_fire_on_document_furniture():
    """A form row directly above an address block matches the street shape
    perfectly ("Seite 1" over "10243 Berlin"), and the rule must not take it.
    It must also never fire without a postcode to anchor on."""
    for text in ("Seite 1\n10243 Berlin", "Telefon 030 12\n10243 Berlin"):
        addrs = [d["value"] for d in detect_safety_net(text) if d["type"] == "ADDRESS"]
        assert addrs == ["10243 Berlin"], f"{text!r} -> {addrs}"
    assert detect_safety_net("Am Dünenwald 60 ist schön.") == []


def test_identifier_continuation_does_not_bite_the_next_word():
    """"10023 S" - the S of "Seite" - was captured as part of the identifier.
    Real multi-token identifiers must keep working."""
    assert [d["value"] for d in detect_safety_net("Kennzeichen B-XY 1234 wurde erfasst.")] == ["B-XY 1234"]
    assert [d["value"] for d in detect_safety_net("Aktenzeichen 12 O 345/24 liegt vor.")] == ["12 O 345/24"]


def test_bare_kvnr_spec_vectors():
    """The check digit implements GKV Anlage 1 (2023 revision) - anchored to the
    spec's own two worked examples, not to the synthetic generator, so the
    generator and the validator cannot drift into agreeing by construction."""
    from fallback import kvnr_checksum_ok

    assert kvnr_checksum_ok("A000500015")  # Hauptversicherter example, PZ 5
    assert kvnr_checksum_ok("C000500021")  # Familienversicherter example, PZ 1
    # Every other check digit for the same stem must fail.
    assert [d for d in range(10) if kvnr_checksum_ok(f"A00050001{d}")] == [5]
    assert [d for d in range(10) if kvnr_checksum_ok(f"C00050002{d}")] == [1]


def test_bare_kvnr_unlabelled_caught_invalid_ignored():
    """Without this rule an unlabelled bare KVNR leaks through the whole
    pipeline. The checksum is what makes the shape safe to match: a random
    letter+9-digit order number passes 1 time in 10, a real KVNR always."""
    got = [d["value"] for d in detect_safety_net("Auf der Karte steht A000500015, die Karte ist neu.")
           if d["type"] == "INSURANCE_ID"]
    assert got == ["A000500015"]
    # Same shape, wrong check digit: an order/tracking number stays readable.
    for text in (
        "Bestellnummer A000500013 bitte bei Rückfragen angeben.",
        "Sendung B123456789 ist unterwegs.",  # checksum for B12345678 is 2, not 9
    ):
        got = [d for d in detect_safety_net(text) if d["type"] == "INSURANCE_ID"]
        assert got == [], f"{text!r} -> {got}"


def test_pension_number_check_digit_follows_the_statute():
    """§ 2 Abs. 6 VKVV, checked against numbers worked by hand rather than by
    the function: 6,5,1,7,0,8,3,9 | J = 1,0 | 0,0 under the weights
    2,1,2,5,7,1,2,1,2,1,2,1 gives cross sums adding up to 43, check digit 3.
    A letter before J keeps its leading zero (A = 0,1)."""
    from fallback import pension_number_checksum_ok

    assert pension_number_checksum_ok("65170839J003")
    assert pension_number_checksum_ok("65 170839 J 003")
    assert [d for d in range(10) if pension_number_checksum_ok(f"65170839J00{d}")] == [3]
    assert [d for d in range(10) if pension_number_checksum_ok(f"12150385M52{d}")] == [6]
    assert [d for d in range(10) if pension_number_checksum_ok(f"12150385A52{d}")] == [2]
    assert pension_number_checksum_ok("65170839j003")
    assert pension_number_checksum_ok("65-170839-J-003")
    assert pension_number_checksum_ok("12 150385 M 52 6")


def test_the_published_sample_numbers_carry_no_valid_check_digit():
    """The Deutsche Rentenversicherung prints "65 170839 J 08 8" and
    "33 160894 W 098" as examples. Worked by hand, both cross sums add up to
    51, check digit 1: the samples are not numbers anyone holds, and the net
    leaves them readable."""
    from fallback import pension_number_checksum_ok

    assert not pension_number_checksum_ok("65 170839 J 08 8")
    assert not pension_number_checksum_ok("33 160894 W 098")
    for text in ("Beispiel: 65 170839 J 08 8", "Sie sieht so aus: 33 160894 W 098."):
        assert [d for d in detect_safety_net(text) if d["type"] == "INSURANCE_ID"] == [], text


def test_pension_number_without_a_label_is_detected():
    """A payroll row prints the number between other columns with no label in
    front of it, compact or spaced as on the SV-Ausweis."""
    for text, want in (
        ("vd 17.08.39 30 9111 209 65170839J003 10243 Musterbank", "65170839J003"),
        ("vd 17.08.39 30 9111 209 65 170839 J 003 10243 Musterbank", "65 170839 J 003"),
        ("SV-Nr 65 170839 J003, Steuerklasse 1", "65 170839 J003"),
        ("RV-Nummer 65  170839  J  003", "65  170839  J  003"),  # a fixed-width PDF pads the gaps
    ):
        got = [d["value"] for d in detect_safety_net(text) if d["type"] == "INSURANCE_ID"]
        assert got == [want], f"{text!r} -> {got}"


def test_pension_number_in_other_spellings_is_detected():
    """A scanner or a typist lowercases the letter, forms and exports join the
    groups with hyphens, and the Deutsche Rentenversicherung sets the check
    digit apart."""
    for text, want in (
        ("vd 17.08.39 30 9111 209 65170839j003 10243 Musterbank", "65170839j003"),
        ("vd 17.08.39 30 9111 209 65 170839 j 003 10243 Musterbank", "65 170839 j 003"),
        ("vd 17.08.39 30 9111 209 65-170839-J-003 10243 Musterbank", "65-170839-J-003"),
        ("SV-Nr. 65 \u2013 170839 \u2013 J \u2013 003", "65 \u2013 170839 \u2013 J \u2013 003"),  # a typeset dash
        ("Versicherungsnummer 12 150385 M 52 6 (RV)", "12 150385 M 52 6"),
        ("vd 12-150385-m-526 10243", "12-150385-m-526"),
        # Digits that \d reads and a scanner or a converter may produce.
        ("SV-Nr \uff16\uff15\uff11\uff17\uff10\uff18\uff13\uff19J\uff10\uff10\uff13", "\uff16\uff15\uff11\uff17\uff10\uff18\uff13\uff19J\uff10\uff10\uff13"),
        ("SV-Nr 6517083\uff19J003", "6517083\uff19J003"),
    ):
        got = [d["value"] for d in detect_safety_net(text) if d["type"] == "INSURANCE_ID"]
        assert got == [want], f"{text!r} -> {got}"


def test_codes_shaped_like_a_pension_number_stay_readable():
    """Eight digits, a capital and three digits is also an article or batch
    code. Without a valid check digit, or with a digit too many, it is not
    redacted as an insurance number."""
    for text in (
        "Ersatzteil 12345678A123 ist auf Lager.",  # the check digit would be 4
        "Charge 65170839J004 wurde gesperrt.",
        "Position 12 345678 A 123 geliefert.",
        "Seriencode 65170839J0031 und 165170839J003",
        "klein geschrieben 65170839j004",
        "Teil 12-345678-a-123 nachbestellt",  # the check digit would be 4
        # Valid check digits in groups no number is printed in: a code and a
        # quantity, and a measurement.
        "Lieferung 12150385M52 6 Stück",
        "Maße 1200 1800 x 600 mm",
        "Stand 20241215T103000",
    ):
        got = [d for d in detect_safety_net(text) if d["type"] == "INSURANCE_ID"]
        assert got == [], f"{text!r} -> {got}"


def test_an_email_glued_to_a_phone_number_ends_at_its_tld():
    """Text extraction drops the space between two fields of a letterhead.
    Read as one token, "org0170..." is no TLD and neither entity was found.
    No TLD holds a digit, so the address ends where the digits start, and the
    digits are a phone number of their own."""
    for text, email, phone in (
        ("E-Mail: max.muster@example.org01701234567", "max.muster@example.org", "01701234567"),
        ("kontakt@talbach.example0170 1234567\nFax", "kontakt@talbach.example", "0170 1234567"),
        ("mail a.lind@fennimore.example555-123-4567 today", "a.lind@fennimore.example", "555-123-4567"),
        # The same seam behind an address a scanner spaced.
        ("max.muster@example. org01701234567", "max.muster@example. org", "01701234567"),
        ("info@nuernberger. de0911123456", "info@nuernberger. de", "0911123456"),
    ):
        got = {(d["type"], d["value"]) for d in detect_safety_net(text)}
        assert ("EMAIL", email) in got, f"{text!r} -> {got}"
        assert ("PHONE", phone) in got, f"{text!r} -> {got}"


def test_an_email_glued_to_a_capitalised_word_ends_at_its_tld():
    """Text extraction also glues the next label of a letterhead onto the
    address: "orgTel" is no TLD. A capital after the last lowercase letter of
    the TLD ends it, whatever the case of the domain in front."""
    for text, want in (
        ("E-Mail: max.muster@example.orgTel.: 0170 1234567", {("EMAIL", "max.muster@example.org"), ("PHONE", "0170 1234567")}),
        ("info@talbach.deTelefon 0911 123456", {("EMAIL", "info@talbach.de"), ("PHONE", "0911 123456")}),
        ("max@example.orgDE89370400440532013000", {("EMAIL", "max@example.org"), ("IBAN", "DE89370400440532013000")}),
        ("E-Mail: info@talbachBau.deWeb: www.talbach.example", {("EMAIL", "info@talbachBau.de")}),
        ("Max.Muster@Example.OrgTel. 0170 1234567", {("EMAIL", "Max.Muster@Example.Org"), ("PHONE", "0170 1234567")}),
        ("info@talbach.de\u00d6zdemir & Partner", {("EMAIL", "info@talbach.de")}),
        # A mailbox called super is an address, not Kotlin.
        ("super@agentur.deTelefon 0911 123456", {("EMAIL", "super@agentur.de"), ("PHONE", "0911 123456")}),
    ):
        got = {(d["type"], d["value"]) for d in detect_safety_net(text)}
        assert want <= got, f"{text!r} -> {got}"


def test_an_all_caps_email_glued_to_digits_ends_at_its_tld():
    """A letterhead in capitals glues the same way, and a TLD in capitals ends
    where the digits start just as well."""
    for text, email, phone in (
        ("E-MAIL: MAX.MUSTER@EXAMPLE.ORG01701234567", "MAX.MUSTER@EXAMPLE.ORG", "01701234567"),
        ("INFO@TALBACH.DE0911123456", "INFO@TALBACH.DE", "0911123456"),
        ("Max@Example.Org0170 1234567", "Max@Example.Org", "0170 1234567"),
    ):
        got = {(d["type"], d["value"]) for d in detect_safety_net(text)}
        assert {("EMAIL", email), ("PHONE", phone)} <= got, f"{text!r} -> {got}"
    # A capitalised word ends a TLD in capitals at its own capital.
    text = "MAX.MUSTER@EXAMPLE.ORGAm D\u00fcnenwald 60\n12345 Musterstadt"
    got = {(d["type"], d["value"]) for d in detect_safety_net(text)}
    assert {("EMAIL", "MAX.MUSTER@EXAMPLE.ORG"), ("ADDRESS", "Am D\u00fcnenwald 60")} <= got, got


def test_a_seam_is_a_line_break_for_the_rules():
    """The street rule takes up to three capitalised words, dots included, so
    across a blank it read the domain in front as part of the street:
    "Talbach.de Am Dunenwald 60" is in no text and could not be placed."""
    for text in (
        "Info@Talbach.deAm D\u00fcnenwald 60\n12345 Musterstadt",
        "kontakt@Muster-GmbH.deAm Rain 3\n12345 Talbach",
    ):
        streets = [d["value"] for d in detect_safety_net(text) if d["type"] == "ADDRESS" and not d["value"][0].isdigit()]
        assert streets and all("@" not in v and ".de" not in v for v in streets), f"{text!r} -> {streets}"


def test_a_case_change_in_code_or_a_domain_is_no_seam():
    """Kotlin's labelled this and super name a class, not a domain, even where
    the method begins with a TLD (".to", ".is"). A capital that a dot and a
    label follow is part of the domain."""
    for text, emails in (
        ("val s = this@MainActivity.toString()", []),
        ("if (this@Editor.isEmpty) return", []),
        ("super@Base.toString()", []),
        # The matrix product, written with blanks around it.
        ("y = x @ self.toTensor()", []),
        ("logits = h @ model.toDense().T", []),
        ("out = a @ b.isPositive()", []),
        ("max@firma.deTelefon.de antwortet", ["max@firma.deTelefon.de"]),
    ):
        got = [d["value"] for d in detect_safety_net(text) if d["type"] == "EMAIL"]
        assert got == emails, f"{text!r} -> {got}"


def test_every_rule_reads_the_field_glued_behind_an_email():
    """The seam is a word boundary for the whole net, not only for phones."""
    for text, want in (
        ("max.muster@example.de65170839J003", ("INSURANCE_ID", "65170839J003")),
        ("info@talbach.example12345 Berlin", ("ADDRESS", "12345 Berlin")),
        ("max@example.de01.02.1980", ("DATE", "01.02.1980")),
    ):
        got = {(d["type"], d["value"]) for d in detect_safety_net(text)}
        assert want in got, f"{text!r} -> {got}"


def test_digits_glued_to_an_email_are_not_always_a_phone():
    """The seam ends the address; it does not make a phone out of a year, and a
    digit inside a domain label still belongs to the domain."""
    for text, emails in (
        ("max.muster@example.org2024 abgelegt", ["max.muster@example.org"]),
        ("info@mail2.talbach.example antwortet", ["info@mail2.talbach.example"]),
        ("info@talbach.example2.de antwortet", ["info@talbach.example2.de"]),
    ):
        dets = detect_safety_net(text)
        assert [d["value"] for d in dets if d["type"] == "EMAIL"] == emails, f"{text!r} -> {dets}"
        assert [d for d in dets if d["type"] == "PHONE"] == [], f"{text!r} -> {dets}"
    # Glued to a word that is no address, a number stays the recogniser's call.
    assert [d for d in detect_safety_net("Bestellung ABC01701234567 offen") if d["type"] == "PHONE"] == []


def test_a_version_spec_is_not_an_address_glued_to_digits():
    """Only a TLD that exists opens a seam. "beta" or "png" followed by a digit
    is a package version or a file name."""
    for text in ("mise use rails@7.1.0.beta1", "bump mylib@2.0.0.rc2 now", "node@20.lts2", "logo@2x.png1"):
        got = [d for d in detect_safety_net(text) if d["type"] == "EMAIL"]
        assert got == [], f"{text!r} -> {got}"


# --- Long runs ---------------------------------------------------------------

#: Texts that made a pattern read a run to its end from every start in it.
_LONG_RUNS = {
    "dotted labels": lambda n: "a." * (n // 2),
    "hyphenated labels": lambda n: "a-" * (n // 2),
    "digits": lambda n: "1" * n,
    "groups of three digits": lambda n: "123." * (n // 4),
    "dotted labels in front of an @": lambda n: "a." * (n // 2) + "@x",
    "a local part with no address behind it": lambda n: "a%" * (n // 2) + "@x-",
    "labels behind an internal one": lambda n: "_x.intern" + ".a" * (n // 2),
    "a dotted identifier": lambda n: "Kundennummer " + "A." * (n // 2),
    "a domain that never ends in a TLD": lambda n: "a@" + "b-" * (n // 2) + "@c",
    "blanks behind a label": lambda n: "Kundennummer " + " \t" * (n // 2),
    "token starts that never reach a dot": lambda n: "eyJ-" * (n // 4),
    "a label and a postcode on every line": lambda n: "Nr AB\n12345 Ab " * (n // 15),
    "pension-number shapes without a check digit": lambda n: "12 345678 A 12 " * (n // 15),
    "addresses glued to a digit": lambda n: "a@b.cd1 " * (n // 8),
    "a spaced domain that never reaches a digit": lambda n: "a@b" + " . b" * (n // 4),
    "a long label glued behind a TLD": lambda n: "a@b.cd" + "1a" * (n // 2),
    "pension-number shapes with dashes, no check digit": lambda n: "12-345678-a-12 3 " * (n // 17),
    "addresses glued to a capital": lambda n: "a@b.cdA " * (n // 8),
    "a long label of case changes behind a TLD": lambda n: "a@b.cd" + "Ab" * (n // 2),
    "capitalised words glued behind TLDs in capitals": lambda n: "a@B.CDAb " * (n // 9),
    "groups of two digits": lambda n: "12 " * (n // 3),
    "addresses behind an IP label": lambda n: "IP " + "10.0.0.1, " * (n // 10),
    "masked groups": lambda n: "DE12 **** " * (n // 10),
    "parentheses with numbers": lambda n: "( 12 )345 " * (n // 10),
    "digit groups between no-break spaces": lambda n: "1234 " * (n // 5),
    "IBAN starts between tabs": lambda n: "DE89\t3704\t" * (n // 10),
}


def test_the_net_takes_time_in_proportion_to_the_text(monkeypatch):
    """One request may carry 50,000 characters. A pattern that restarts inside
    a run needs the square of its length: a minute for one request, during
    which Presidio's own timeout drops the e-mail pattern.

    Compared are two lengths of the same text, not a time limit, so a slow
    runner does not decide the result. Sixteen times the text may take
    sixteen times as long; the square would be 256, and the limit sits
    halfway between the two. The clock is the CPU time of this thread, which
    other processes on the runner do not move.

    Each text is timed twice. The phone recogniser needs more time for a
    character than everything else together, in proportion to the text, and
    a square that is still small at these lengths disappears behind it. So
    the net also runs without it.
    """
    import time

    import fallback

    def fastest(text: str) -> float:
        best = float("inf")
        for _ in range(3):
            started = time.thread_time()
            detect_safety_net(text)
            best = min(best, time.thread_time() - started)
        return best

    detect_safety_net("lena.krause@talbach-beispiel.de")  # the first call loads the recognisers
    every = fallback._get_recognizers()
    without_phone = [r for r in every if "PHONE_NUMBER" not in r.supported_entities]
    assert len(without_phone) == len(every) - 1
    for label, recognizers in (("the whole net", every), ("the net without the phone recogniser", without_phone)):
        monkeypatch.setattr(fallback, "_recognizers", recognizers)
        for name, run in _LONG_RUNS.items():
            short, long = fastest(run(2000)), fastest(run(32000))
            assert long / short < 64, (
                f"{label}, {name}: {short * 1000:.1f} ms for 2,000 characters, {long * 1000:.1f} ms for 32,000"
            )


def _soup(rng, tokens: list[str]) -> str:
    # A few heavy tokens per text, so that runs get long.
    weights = [rng.choice((1, 1, 1, 6, 30)) for _ in tokens]
    return "".join(rng.choices(tokens, weights=weights, k=rng.choice((2, 4, 8, 20, 60, 150))))


def test_a_skipped_run_changes_no_detection():
    """The skip must not cost a match: after a start that fails, it may only
    pass over text in which no later start would have matched. Each pattern
    is compared with its plain form on random text, once with the skip on
    every run of two characters, where random text meets it all the time."""
    import random
    import re

    import fallback

    soups = {
        "amount": ["1", "22", "333", "4444", ".", ",", ".333", ",333", ".1", " €", "€", " ", "k€", " EUR", "$", " Mio.", "a"],
        "host": ["a", "wiki", ".", ".", "-", "_", " ", "/", "intern", "internal", "lan", ".intern", ".lan.", "X", "ä", "1", "a.", "a-"],
        "email": ["a", "lena", ".", ".", "@", "@", " ", "-", "_", "%", "+", ".de", ".com", "!", "\n", "A", "ä", "/", "..", "a@b.de", " . ", "1"],
        "jwt": ["eyJ", "eyJ", "-", "_", ".", ".", "abcdefghij", "a", " ", "1", "!", "eyJabcdefghij.", "\n"],
    }
    patterns = {
        "amount": (fallback._AMOUNT, fallback._AMOUNT_SKIP, re.IGNORECASE),
        "host": (fallback._INTERNAL_HOST, fallback._INTERNAL_HOST_SKIP, re.IGNORECASE),
        "email": (fallback._OCR_EMAIL, fallback._OCR_EMAIL_SKIP, 0),
        "jwt": (fallback._JWT, fallback._JWT_SKIP, 0),
    }
    rng = random.Random(20)
    for long_run in (2, fallback._LONG_RUN):
        skipped = 0
        for name, (entity, skip, flags) in patterns.items():
            plain = re.compile(entity, flags)
            skipping = fallback._skipping("entity", entity, skip, flags, long_run)
            for _ in range(1500):
                text = _soup(rng, soups[name])
                matches = list(skipping.finditer(text))
                skipped += sum(m.group("entity") is None for m in matches)
                got = [m.span("entity") for m in matches if m.group("entity") is not None]
                assert got == [m.span() for m in plain.finditer(text)], (name, long_run, text)
        # The comparison says nothing unless the skip was taken.
        assert skipped > 100, (long_run, skipped)


def test_the_bounded_email_pattern_finds_what_presidios_finds():
    import random

    from presidio_analyzer import Pattern
    from presidio_analyzer.predefined_recognizers import EmailRecognizer

    import fallback

    bounded = next(r for r in fallback._get_recognizers() if "EMAIL_ADDRESS" in r.supported_entities)
    # Presidio ships the pattern the bound was built for. If this fails after
    # an upgrade, the stock recogniser is in use and long runs are unbounded.
    assert type(bounded).__name__ == "BoundedEmailRecognizer"

    stock = EmailRecognizer()
    tokens = ["a", "lena", ".", ".", "@", "@", " ", "-", "_", "%", "+", ".de", ".com", "!", "\n", "A", "ä", "/",
              "'", "..", "a@b.de", "x@y.com", " . ", "1", "co.uk", "#", "?"]  # fmt: skip
    rng = random.Random(21)
    for long_run in (2, fallback._LONG_RUN):
        recognizer = type(bounded)(patterns=[Pattern("Email (Medium)", fallback._bounded_email_pattern(long_run), 0.5)])
        for _ in range(1500):
            text = _soup(rng, tokens)
            got, want = (
                [(r.start, r.end, r.score) for r in rec.analyze(text=text, entities=["EMAIL_ADDRESS"], nlp_artifacts=None)]
                for rec in (recognizer, stock)
            )
            assert got == want, (long_run, text)


def test_an_address_behind_a_long_run_is_still_found():
    """Presidio stops a pattern after its timeout and reports nothing for the
    whole text. An address in capitals is one only that pattern reads."""
    text = "a." * 24000 + "@x - Antwort bitte an LENA.KRAUSE@TALBACH-BEISPIEL.DE senden."
    got = [d["value"] for d in detect_safety_net(text) if d["type"] == "EMAIL"]
    assert got == ["LENA.KRAUSE@TALBACH-BEISPIEL.DE"]


def test_keys_and_tokens_come_in_the_order_one_pattern_would_find_them(monkeypatch):
    """The JWT pattern is separate from the other keys so that it can skip.
    One pattern holding both reports the leftmost match and nothing that
    starts inside it; reading the two apart must give the same list, also
    where a key sits inside a token or a token inside a key."""
    import random
    import re

    import fallback

    keys = fallback._API_KEY_RE.pattern
    assert keys.endswith(r")\b")
    token = fallback._JWT.removeprefix(r"\b").removesuffix(r"\b")
    both = re.compile(keys.removesuffix(r")\b") + "|" + token + r")\b")

    tokens = ["eyJ", "eyJ", "-", "_", ".", ".", "abcdefghij", "a", "sk-", "AKIA", "ABCDEFGH12345678", "ghp_", "xoxb-",
              " ", "sk_live_", "abcdefgh", "1", "Z", "\n", "!", "eyJabcdefghij.", "sk-a"]  # fmt: skip
    rng = random.Random(22)
    for long_run in (2, fallback._LONG_RUN):
        monkeypatch.setattr(fallback, "_JWT_RE", fallback._skipping("jwt", fallback._JWT, fallback._JWT_SKIP, 0, long_run))
        found = {"eyJ": 0, "key": 0}
        for _ in range(3000):
            text = _soup(rng, tokens)
            want = [m.group(0) for m in both.finditer(text)]
            assert list(fallback._credentials(text)) == want, (long_run, text)
            for value in want:
                found["eyJ" if value.startswith("eyJ") else "key"] += 1
        assert min(found.values()) > 100, found

    text = "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJlLXRlc3Q und sk_test_4eC39HqLyjWDarjt"
    assert [d["value"] for d in detect_safety_net(text) if d["type"] == "CREDENTIAL"] == [
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJlLXRlc3Q",
        "sk_test_4eC39HqLyjWDarjt",
    ]


def test_a_street_name_needs_a_word_in_front_of_its_ending():
    """The ending alone is the word "Straße", not a street name. A lookbehind
    checks the character in front of it; the form before it, any number of
    word characters and then the ending, read a long token from every
    position in it."""
    import random
    import re
    import time

    import fallback

    assert fallback.looks_like_street_name("Poststraße")
    assert fallback.looks_like_street_name("Hartmannstr.")
    assert fallback.looks_like_street_name("in der Lindenallee wohnen")
    assert not fallback.looks_like_street_name("Straße")
    assert not fallback.looks_like_street_name("die Allee entlang")
    assert not fallback.looks_like_street_name("Poststraßen")

    plain = re.compile(rf"\w+{fallback._STREET_SUFFIX}\.?$", re.IGNORECASE)
    parts = ["a", "Post", "straße", "str", "str.", "weg", "Weg", "allee", ".", "-", "1", "ä", "platz", "x"]
    rng = random.Random(23)
    hits = 0
    for _ in range(3000):
        token = "".join(rng.choices(parts, k=rng.choice((1, 2, 3, 5))))
        want = plain.search(token) is not None
        assert fallback.looks_like_street_name(token) == want, token
        hits += want
    assert 300 < hits < 2700, hits

    def fastest(token: str) -> float:
        best = float("inf")
        for _ in range(3):
            started = time.thread_time()
            fallback.looks_like_street_name(token)
            best = min(best, time.thread_time() - started)
        return best

    short, long = fastest("a" * 2000), fastest("a" * 32000)
    assert long / short < 64, f"{short * 1000:.2f} ms for 2,000 characters, {long * 1000:.2f} ms for 32,000"
