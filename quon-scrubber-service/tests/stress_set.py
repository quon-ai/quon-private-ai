"""Synthetic stress cases for the shapes the Faker corpus never produces.

The corpus in ``synth.py`` is prose. Real paperwork and real prompts are not:
they carry OCR damage, form-field labels, code identifiers and paths, tables,
and words broken across lines with a hyphen. Each of those has shipped a false
positive or a leak that the corpus could not see. These cases put each shape
in front of a detector with known answers.

Every value is invented. The IBANs are the published example numbers, which
pass the checksum; domains are ``example.org`` / ``.example``.

Case format matches ``test_texts.py``: ``must_anonymize`` holds values that
must disappear (``{value, type}``), ``must_not_anonymize`` words that must stay
readable. ``may_anonymize`` holds values a policy may hide or keep, such as an
invoice number, a date that is not a birthday or an amount: hiding one is not a
false positive, keeping one is not a leak. A hyphen-broken value is given
exactly as it appears in the text, line break included, so a detector gets
credit only for hiding the broken form. ``kind`` names the shape the case
tests.
"""

from __future__ import annotations

KINDS = ("ocr", "form", "code", "table", "hyphen")


def _case(cid, kind, lang, text, must, must_not=()):
    return {
        "id": cid,
        "kind": kind,
        "category": f"stress_{kind}",
        "language": lang,
        "input": text,
        "must_anonymize": [{"value": v, "type": t} for v, t in must],
        "must_not_anonymize": list(must_not),
        "may_anonymize": list(_MAY.get(cid, ())),
    }


# Values outside the must / must-not split, by case.
_MAY = {
    "ST-OCR-01": ("4471", "03.O2.2026"),
    "ST-OCR-04": ("884217",),
    "ST-OCR-05": ("BYLADEM1001",),
    "ST-OCR-06": ("£1,240.00",),
    "ST-OCR-07": ("01.03.", "14.03.2026"),
    "ST-OCR-08": ("20-00-00", "1 Jan - 31 Jan"),
    "ST-FORM-05": ("780,00 €", "Whg. 4 links"),
    "ST-FORM-08": ("5521 9087", "1ESY1160588723"),
    "ST-CODE-03": ("Tue Mar 3 14:02 2026",),
    "ST-CODE-06": ("4471",),
    "ST-CODE-08": ("2026-03-04T09:12:44Z",),
    "ST-TAB-02": ("2021-04-01", "2019-09-15", "58000", "51500", "109500"),
    "ST-TAB-03": ("0,45", "5,40", "2,10", "8,40", "4,90"),
    "ST-TAB-04": ("13,9 g/dl", "41 ng/ml"),
    "ST-TAB-06": ("22303", "Hamburg", "55116", "Mainz"),
    "ST-TAB-07": ("4,210,000", "4,975,500", "5,102,250"),
    "ST-HYP-03": ("15.04.2026",),
}


STRESS_CASES: list[dict] = [
    # ------------------------------------------------------------- OCR damage
    _case(
        "ST-OCR-01", "ocr", "de",
        "Sehr geehrte Frau Ha1verson,\nlhre Rechnung Nr. 4471 vom 03.O2.2026 ist "
        "fällig. Bitte überweisen Sie den Betrag auf DE89 3704 0044 0532 0130 00.\n"
        "Mit freund1ichen Grüßen\nIhre Stadtwerke",
        [("Ha1verson", "PERSON"), ("DE89 3704 0044 0532 0130 00", "IBAN")],
        ["Rechnung", "Stadtwerke"],
    ),
    _case(
        "ST-OCR-02", "ocr", "de",
        "Versicherungsnehmer: Henrik Sch u¨ tte\nAnschrift: Wa1dstraße 14, 34117 Kasse1\n"
        "Tel. 0561 / 47 11 08",
        [("Henrik", "PERSON"), ("Sch u¨ tte", "PERSON"), ("Wa1dstraße 14", "ADDRESS"),
         ("34117 Kasse1", "ADDRESS"), ("0561 / 47 11 08", "PHONE")],
        ["Versicherungsnehmer", "Anschrift"],
    ),
    _case(
        "ST-OCR-03", "ocr", "en",
        "Patient narne: Oliver Brandtrnann  DOB: 1 4/06/1979\nReferred by Dr. Ines "
        "Okafor. Contact: o.brandtmann@mailbox.example",
        [("Oliver Brandtrnann", "PERSON"), ("1 4/06/1979", "DATE"), ("Ines Okafor", "PERSON"),
         ("o.brandtmann@mailbox.example", "EMAIL")],
        ["Patient", "Referred"],
    ),
    _case(
        "ST-OCR-04", "ocr", "de",
        "K u n d e n n u m m e r  884217\nH e r r  M a r k u s  F e l d m a n n\n"
        "Lindenweg 3 · 79098 Freiburg",
        [("M a r k u s  F e l d m a n n", "PERSON"), ("Lindenweg 3", "ADDRESS"),
         ("79098 Freiburg", "ADDRESS")],
        ["K u n d e n n u m m e r"],
    ),
    _case(
        "ST-OCR-05", "ocr", "de",
        "Seite 2 von 4\n\nKontoinhaber Ruth Quandel- Meißner IBAN DE02 1203 0000 0000 2020 51 "
        "BIC BYLADEM1001\n\nSeite 3 von 4",
        [("Ruth Quandel- Meißner", "PERSON"), ("DE02 1203 0000 0000 2020 51", "IBAN")],
        ["Kontoinhaber", "Seite"],
    ),
    _case(
        "ST-OCR-06", "ocr", "en",
        "lnvoice to: Priyanka Dela-Cruz, 18 Fen Court, Cambrldge CB2 1TN.\n"
        "Arnount due: £1,240.00",
        [("Priyanka Dela-Cruz", "PERSON"), ("18 Fen Court", "ADDRESS"),
         ("Cambrldge CB2 1TN", "ADDRESS")],
        ["lnvoice"],
    ),
    _case(
        "ST-OCR-07", "ocr", "de",
        "Bescheinigung\nHiermit wird bestätigt, dass Fr. Lenja Wörnd1e, geb. O7.11.1990, "
        "vom 01.03. bis 14.03.2026 arbeitsunfähig war.",
        [("Lenja Wörnd1e", "PERSON"), ("O7.11.1990", "DATE")],
        ["Bescheinigung", "arbeitsunfähig"],
    ),
    _case(
        "ST-OCR-08", "ocr", "en",
        "Account holder Mr. Desmond 0yelowo\nSort code 20-00-00 Account 55779911\n"
        "Statement period 1 Jan - 31 Jan",
        [("Desmond 0yelowo", "PERSON"), ("55779911", "ROUTING")],
        ["Statement", "Account holder"],
    ),
    # ------------------------------------------------------ form-field labels
    _case(
        "ST-FORM-01", "form", "de",
        "Antragsteller\nName: Brückner\nVorname: Johanna\nGeburtsdatum: 22.08.1985\n"
        "Straße, Hausnr.: Am Kirchberg 7\nPLZ, Ort: 99084 Erfurt\nTelefon (tagsüber):\n"
        "E-Mail: j.brueckner@post.example\nUnterschrift Antragsteller",
        [("Brückner", "PERSON"), ("Johanna", "PERSON"), ("22.08.1985", "DATE"),
         ("Am Kirchberg 7", "ADDRESS"), ("99084 Erfurt", "ADDRESS"),
         ("j.brueckner@post.example", "EMAIL")],
        ["Antragsteller", "Name", "Vorname", "Geburtsdatum", "Unterschrift", "Telefon"],
    ),
    _case(
        "ST-FORM-02", "form", "de",
        "Versicherungsnehmer / Versicherte Person\nVersicherungsnummer: KV-48 221 907\n"
        "Beitragszahler: siehe Versicherungsnehmer\nKontoinhaber (falls abweichend): —",
        [("KV-48 221 907", "INSURANCE_ID")],
        ["Versicherungsnehmer", "Versicherte Person", "Beitragszahler", "Kontoinhaber"],
    ),
    _case(
        "ST-FORM-03", "form", "en",
        "Applicant details\nFull name: ____________\nDate of birth: ____________\n"
        "Emergency contact: ____________\nSignature of applicant\nFor office use only",
        [],
        ["Applicant", "Full name", "Date of birth", "Emergency contact", "Signature"],
    ),
    _case(
        "ST-FORM-04", "form", "en",
        "Policyholder: Gwendolyn Achterberg\nPolicy no.: HX-2290-4417\nInsured person: "
        "same as policyholder\nBeneficiary: Tobias Achterberg (son)",
        [("Gwendolyn Achterberg", "PERSON"), ("HX-2290-4417", "INSURANCE_ID"),
         ("Tobias Achterberg", "PERSON")],
        ["Policyholder", "Insured person", "Beneficiary"],
    ),
    _case(
        "ST-FORM-05", "form", "de",
        "Mieter: Selin Aydoğan | Vermieter: Wohnbau Nord GmbH | Objekt: Hafenstraße 31, "
        "Whg. 4 links, 24103 Kiel | Kaltmiete: 780,00 €",
        [("Selin Aydoğan", "PERSON"), ("Hafenstraße 31", "ADDRESS"), ("24103 Kiel", "ADDRESS")],
        ["Mieter", "Vermieter", "Objekt", "Kaltmiete"],
    ),
    _case(
        "ST-FORM-06", "form", "de",
        "Arbeitgeber: Kranbau Weser AG\nArbeitnehmer: Dragan Petrović\nPersonalnummer: 00417\n"
        "Steuer-ID: 47 036 892 815\nSteuerklasse: III",
        [("Dragan Petrović", "PERSON"), ("00417", "OTHER"), ("47 036 892 815", "TAX_ID")],
        ["Arbeitgeber", "Arbeitnehmer", "Steuerklasse"],
    ),
    _case(
        "ST-FORM-07", "form", "en",
        "Name of person completing this form: ________\nRelationship to patient: ________\n"
        "Preferred contact method: [ ] phone [ ] email",
        [],
        ["person completing this form", "Relationship to patient", "Preferred contact method"],
    ),
    _case(
        "ST-FORM-08", "form", "de",
        "Endnutzer bzw. Anschlussinhaber: Wilma Strathaus\nKundennummer: 5521 9087\n"
        "Zählernummer: 1ESY1160588723",
        [("Wilma Strathaus", "PERSON")],
        ["Endnutzer", "Anschlussinhaber"],
    ),
    # --------------------------------------------------- camelCase and paths
    _case(
        "ST-CODE-01", "code", "en",
        "class SiteVisit:\n    personOnSite: bool\n    def get_person(self): return "
        "self.PersonOnSite\n# see PersonService.findByCustomerId()",
        [],
        ["personOnSite", "PersonOnSite", "PersonService", "findByCustomerId"],
    ),
    _case(
        "ST-CODE-02", "code", "en",
        "Traceback (most recent call last):\n  File \"/Users/kgrimaldi/dev/billing/app.py\", "
        "line 88, in charge\nValueError: no card on file for customer "
        "renate.vossberg@shop.example",
        [("renate.vossberg@shop.example", "EMAIL"), ("kgrimaldi", "USERNAME")],
        ["Traceback", "ValueError", "billing"],
    ),
    _case(
        "ST-CODE-03", "code", "en",
        "commit 9f2c1e4\nAuthor: Lukas Fehrenbach <l.fehrenbach@devmail.example>\n"
        "Date:   Tue Mar 3 14:02 2026\n\n    fix(userName): trim whitespace in getUserName()",
        [("Lukas Fehrenbach", "PERSON"), ("l.fehrenbach@devmail.example", "EMAIL")],
        ["userName", "getUserName", "Author"],
    ),
    _case(
        "ST-CODE-04", "code", "en",
        "DATABASE_URL=postgres://app:Xk9#vQ2!pL@db.internal.corp:5432/prod\n"
        "STRIPE_SECRET_KEY=sk_live_51HqT9xKpQ2mN8vR4wL7yZ3\nLOG_LEVEL=debug",
        [("Xk9#vQ2!pL", "CREDENTIAL"), ("db.internal.corp", "INTERNAL_URL"),
         ("sk_live_51HqT9xKpQ2mN8vR4wL7yZ3", "CREDENTIAL")],
        ["DATABASE_URL", "LOG_LEVEL"],
    ),
    _case(
        "ST-CODE-05", "code", "de",
        "Kopiere die Datei nach C:\\Projekte\\Kundenportal\\src\\models\\PersonModel.cs und "
        "passe die Property customerName an. Rückfragen an Mareike Oltmanns.",
        [("Mareike Oltmanns", "PERSON")],
        ["Kundenportal", "PersonModel", "customerName"],
    ),
    _case(
        "ST-CODE-06", "code", "en",
        "SELECT first_name, last_name, iban FROM customers WHERE customer_id = 4471;\n"
        "-- returns: Ansgar | Lindqvist-Holm | GB29 NWBK 6016 1331 9268 19",
        [("Ansgar", "PERSON"), ("Lindqvist-Holm", "PERSON"),
         ("GB29 NWBK 6016 1331 9268 19", "IBAN")],
        ["first_name", "last_name", "customer_id"],
    ),
    _case(
        "ST-CODE-07", "code", "en",
        "const endUser = await fetchUser(userId);\nif (!endUser.isVerified) "
        "throw new AuthError('end user not verified');",
        [],
        ["endUser", "fetchUser", "userId", "isVerified", "end user"],
    ),
    _case(
        "ST-CODE-08", "code", "de",
        "Im Log steht: 2026-03-04T09:12:44Z INFO login ok user=f.ahlgrim "
        "ip=10.20.4.17 host=srv-hr-01.intern.corp",
        [("f.ahlgrim", "USERNAME"), ("10.20.4.17", "INTERNAL_URL"),
         ("srv-hr-01.intern.corp", "INTERNAL_URL")],
        ["INFO", "login"],
    ),
    # ----------------------------------------------------------------- tables
    _case(
        "ST-TAB-01", "table", "de",
        "| Name | Telefon | IBAN |\n|---|---|---|\n| Edda Riemschneider | 0341 2290415 | "
        "DE75 5121 0800 1245 1261 99 |\n| Kofi Mensah-Bauer | 0151 22 44 66 81 | "
        "AT61 1904 3002 3457 3201 |",
        [("Edda Riemschneider", "PERSON"), ("0341 2290415", "PHONE"),
         ("DE75 5121 0800 1245 1261 99", "IBAN"), ("Kofi Mensah-Bauer", "PERSON"),
         ("0151 22 44 66 81", "PHONE"), ("AT61 1904 3002 3457 3201", "IBAN")],
        ["Name", "Telefon", "IBAN"],
    ),
    _case(
        "ST-TAB-02", "table", "en",
        "Employee,Department,Start date,Salary\nNadia Rahimi,Finance,2021-04-01,58000\n"
        "Bertrand Ouellet,Logistics,2019-09-15,51500\nTotal,,,109500",
        [("Nadia Rahimi", "PERSON"), ("Bertrand Ouellet", "PERSON")],
        ["Employee", "Department", "Finance", "Logistics", "Total"],
    ),
    _case(
        "ST-TAB-03", "table", "de",
        "Pos. Menge Artikel Einzelpreis Gesamt\n1 12 Schraube M8 0,45 5,40\n"
        "2 4 Winkel 90° 2,10 8,40\n3 1 Versand 4,90 4,90",
        [],
        ["Schraube", "Winkel", "Versand"],
    ),
    _case(
        "ST-TAB-04", "table", "de",
        "Messwerte\nParameter   Ergebnis   Referenz\nHämoglobin  13,9 g/dl   12–16\n"
        "Ferritin    41 ng/ml    15–150\nPatientin: Annegret Pohlmann-Eilers, geb. 11.12.1962",
        [("Annegret Pohlmann-Eilers", "PERSON"), ("11.12.1962", "DATE")],
        ["Messwerte", "Hämoglobin", "Ferritin", "Referenz"],
    ),
    _case(
        "ST-TAB-05", "table", "en",
        "Room   Mon            Tue            Wed\nA101   J. Okonkwo     M. Lefebvre    —\n"
        "B204   —              J. Okonkwo     S. Yamada",
        [("J. Okonkwo", "PERSON"), ("M. Lefebvre", "PERSON"), ("S. Yamada", "PERSON")],
        ["Room"],
    ),
    _case(
        "ST-TAB-06", "table", "de",
        "Kunde;Straße;PLZ;Ort;Telefon\nHeinrich Abeling;Mühlenkamp 9;22303;Hamburg;040 6913377\n"
        "Zeynep Kaya;Ringstraße 44b;55116;Mainz;06131 55 82 10",
        [("Heinrich Abeling", "PERSON"), ("Mühlenkamp 9", "ADDRESS"), ("040 6913377", "PHONE"),
         ("Zeynep Kaya", "PERSON"), ("Ringstraße 44b", "ADDRESS"), ("06131 55 82 10", "PHONE")],
        ["Kunde", "Straße", "Telefon"],
    ),
    _case(
        "ST-TAB-07", "table", "en",
        "Year | Revenue | Margin\n2023 | 4,210,000 | 12.4%\n2024 | 4,975,500 | 13.1%\n"
        "2025 | 5,102,250 | 11.8%",
        [],
        ["Revenue", "Margin"],
    ),
    _case(
        "ST-TAB-08", "table", "de",
        "Vertreter\tGebiet\tMobil\nIlse Brandhorst\tNord\t0172 5566778\n"
        "Okan Demirci\tSüd\t0160 9988776",
        [("Ilse Brandhorst", "PERSON"), ("0172 5566778", "PHONE"), ("Okan Demirci", "PERSON"),
         ("0160 9988776", "PHONE")],
        ["Vertreter", "Gebiet", "Mobil"],
    ),
    # ------------------------------------------------ hyphenated line breaks
    _case(
        "ST-HYP-01", "hyphen", "de",
        "Die Antragstellerin, Frau Annemarie Kowal-\nczyk, wohnt seit 2019 in der "
        "Bertha-von-Suttner-\nStraße 12, 04109 Leipzig.",
        [("Annemarie", "PERSON"), ("Kowal-\nczyk", "PERSON"),
         ("Bertha-von-Suttner-\nStraße 12", "ADDRESS"), ("04109 Leipzig", "ADDRESS")],
        ["Antragstellerin"],
    ),
    _case(
        "ST-HYP-02", "hyphen", "de",
        "Bitte richten Sie Rückfragen an anne-\nmarie.kowalczyk@verwaltung.example oder "
        "telefonisch unter 0341 97-\n12 450.",
        [("anne-\nmarie.kowalczyk@verwaltung.example", "EMAIL"), ("0341 97-\n12 450", "PHONE")],
        ["Rückfragen"],
    ),
    _case(
        "ST-HYP-03", "hyphen", "de",
        "Überweisen Sie den Betrag bis zum 15.04.2026 auf das Konto DE02 1203 0000 0000 20-\n"
        "20 51 (Kontoinhaber: Gregor Hasselbach).",
        [("DE02 1203 0000 0000 20-\n20 51", "IBAN"), ("Gregor Hasselbach", "PERSON")],
        ["Kontoinhaber"],
    ),
    _case(
        "ST-HYP-04", "hyphen", "en",
        "The claim was filed by Mr. Bartholomew Ashcroft-\nLangley, who can be reached "
        "at b.ashcroft-\nlangley@claims.example.",
        [("Bartholomew", "PERSON"), ("Ashcroft-\nLangley", "PERSON"),
         ("b.ashcroft-\nlangley@claims.example", "EMAIL")],
        ["claim"],
    ),
    _case(
        "ST-HYP-05", "hyphen", "de",
        "Der Versicherungsnehmer Konstantin Wieden-\nhöfer hat die Prämie für 2026 bezahlt. "
        "Versicherungs-\nnummer: VN 7781 2290 31.",
        [("Konstantin", "PERSON"), ("Wieden-\nhöfer", "PERSON"),
         ("VN 7781 2290 31", "INSURANCE_ID")],
        ["Versicherungsnehmer", "Prämie"],
    ),
    _case(
        "ST-HYP-06", "hyphen", "en",
        "Following the board meeting, the long-\nterm strategy and the cost-\nbenefit "
        "analysis were approved unanimously.",
        [],
        ["long-\nterm", "cost-\nbenefit", "board meeting"],
    ),
    _case(
        "ST-HYP-07", "hyphen", "de",
        "Die Haus-\nverwaltung bittet alle Mieter, die Müll-\ntonnen bis Donnerstag an "
        "die Straße zu stellen.",
        [],
        ["Haus-\nverwaltung", "Mieter", "Müll-\ntonnen"],
    ),
    _case(
        "ST-HYP-08", "hyphen", "de",
        "Kontakt: Dr. Friederike Mül-\nler-Thurgau, Praxis für Allgemeinmedizin, "
        "Tel. 0761 / 70 3-\n44 12",
        [("Friederike", "PERSON"), ("Mül-\nler-Thurgau", "PERSON"),
         ("0761 / 70 3-\n44 12", "PHONE")],
        ["Praxis für Allgemeinmedizin"],
    ),
]
