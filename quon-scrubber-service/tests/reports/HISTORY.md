# QUON Quality History

Ein Dokument, zwei Teile: oben die **kuratierte Messreihe** (von Hand gepflegt,
eine Zeile pro Erkenntnis), unten das **Auto-Log der Golden-58-Läufe** (der
Harness hängt jede Zeile ans Dateiende an — deshalb steht die Tabelle zuletzt;
nichts darunter einfügen).

## Messreihe: Lokale Anonymisierung

Kuratierte Ergebnisse der Frage: **Wie gut ist QUONs PII-Erkennung ohne Cloud?**
Angestoßen 2026-08-14 (Feedback-User lief auf lokalem Modus ohne erreichbares
Modell — also auf dem nackten Floor — bei statisch-grüner "Geschützt"-Anzeige).

**Messaufbau:** synthetischer Corpus (`tests/synth.py`, ~1.700–1.800 Fälle
DE/EN, Wilson-CIs) via `QUON_RUN_CORPUS=1 QUON_CORPUS_LLM=local|cloud`;
Golden-58 (`tests/expectations.py`, handverlesene harte Fälle) via
`pytest -m integration`. Lokale Läufe: Ollama auf Apple M1 / 16 GB.

⚠️ **Falle, einmal hineingelaufen (2026-08-14):** `runtime_settings.json`
**überstimmt** Env-Variablen (`pii_backend: cloud` gewinnt gegen
`PII_BACKEND=local`). Ein vermeintlicher Lokal-Lauf lief dadurch über die
Cloud — aufgeflogen nur am Ollama-Request-Log. Für echte Lokal-Läufe:
`RUNTIME_SETTINGS_PATH=<datei mit {"pii_backend":"local"}>` setzen und die
Ollama-Requests mitzählen. Ein Lauf ohne diesen Beweis zählt nicht.

## Voller synthetischer Corpus

| Konfiguration                             | Recall   | Leak/Wert | Nachrichten ≥1 Leak | Precision (must-not) | Anmerkungen                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------- | -------- | --------- | ------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| config 1: NER + Regex (Floor)             | 77 %     | 23 %      | 39 %                | 100 %                | Stand 2026-08-14, 1.663 Fälle. CREDENTIAL/DATE/INTERNAL_URL 0 %, PIN/INSURANCE_ID ~1 %, TAX_ID 58 %, ROUTING 52 % — die kontextabhängigen Typen sind ohne LLM blind.                                                                                                                                                                                          |
| cloud: mistral-small-3.2-24b (OpenRouter) | **99 %** | **1 %**   | **2 %**             | 97 % (80 FP)         | 2026-08-14, 1.817 Fälle, 57 min. Erster Cloud-Anker auf dem vollen Corpus. PERSON 1675/1675. Schwächen: INSURANCE_ID 35 % Leak, CREDENTIAL 4,6 %, ROUTING 1,9 %. 12 Fälle fielen auf den Floor zurück (Transient).                                                                                                                                            |
| lokal: qwen2.5:3b (Ollama, M1)            | **85 %** | **15 %**  | **26 %**            | 98 % (55 FP)         | 2026-08-14, 1.817 Fälle, 36 min (~1,2 s/Fall), 1.839 Ollama-Requests verifiziert, 0 Fallbacks. Gewinn ggü. Floor: PERSON 94→97 %, PIN/TAX_ID ~100 %, ROUTING 52→71 %. **Blindstellen bleiben:** CREDENTIAL 83 % Leak, DATE 96 %, INSURANCE_ID 98 %, INTERNAL_URL 99 % — das 3b-Modell erkennt diese kontextabhängigen Typen schlicht nicht.                   |
| lokal: qwen2.5:7b (Ollama, M1)            | **98 %** | **2 %**   | **4 %**             | 98 % (46 FP)         | 2026-08-14, 1.817 Fälle, 0 Fallbacks (Guard scharf). Schließt die 3b-Blindstellen fast vollständig: DATE 96→1 % Leak, PIN/TAX_ID/ROUTING 100 % Recall, PERSON 99 %, INTERNAL_URL 6,5 % Leak. Verbleibend: CREDENTIAL 17,6 %, **INSURANCE_ID 33,3 % — dasselbe Loch wie in der CLOUD (35 %)**: kein Modellgrößen-, sondern ein Prompt-/Typdefinitions-Problem. |

### 2026-09-04 — Re-Derivation INSURANCE_ID/CREDENTIAL + der Finca-Befund

Der Roadmap-Eintrag vom 2026-08-14 („INSURANCE_ID leakt 33–35 % auf jeder
Stufe, Ursache llm_client.py“) war dreifach überholt: Datei gelöscht, Tier
gelöscht, Leak geschlossen. **Neu gemessen auf der heutigen Pipeline
(spaCy → GLiNER → Regex-Netz → V1-Kreuzcheck):**

| Messung (1620 Fälle, 2836 Goldwerte) | GLiNER an | GLiNER aus (Floor) |
| --- | --- | --- |
| INSURANCE_ID Leak | **0,0 %** (98/98) | **0,0 %** (98/98) |
| CREDENTIAL Leak | **0,0 %** (55/55) | **0,0 %** (55/55) |
| PERSON Recall | 99,8 % (1475/1478) | 91 % gesamt-Floor unverändert |

Was der Corpus NICHT sehen konnte (beide Templates trugen ein Label neben der
Nummer): die **nackte, unbeschriftete KVNR** ([A-Z]+9 Ziffern) leakte in
deutscher Prosa — die alte Begründung fürs Weglassen („das Modell fängt sie“)
starb mit dem LLM-Tier. Fix: **amtliche Prüfziffer** (§ 290 SGB V, an beiden
Spec-Beispielen verifiziert) als strukturelles Gate im Regex-Netz — eine
zufällige Bestellnummer passiert zu 10 %, eine echte KVNR immer. Corpus um
unbeschriftete Templates + prüfziffernvalide Werte erweitert; **Floors
INSURANCE_ID und CREDENTIAL 95 → 98** (GLiNER-unabhängig gemessen).

Im selben Zug der read_url-FP „Ruhige Finca“ (E2E 2026-09-04) strukturell
zerlegt: (a) `detect_language` schickte umlaut-transliteriertes Deutsch
(„Suedwesten“, „fuer“) mangels Hint-Treffern ans ENGLISCHE Modell, das aus
kapitalisierten Nominalphrasen Personen machte — Hint-Liste um transliterierte
und Kalender-/Mengenwörter erweitert (jedes einzeln gegen Englisch-Kollision
geprüft); (b) `_keep_person` Guard 5: deklinierte, vokabelbekannte ADJ am
Spananfang mit Kopf im Span = Nominalphrase, kein Name (Case-Morphologie
scopet auf Deutsch — „Big John“, „Lieber Klaus Meier“, „Ernst Weber“
überleben, gemessen). Wirkt auch OHNE GLiNER (E2E/Self-Host-Lücke).

**Real-Daten-Beweis (alle Diffs gegen Vortags-Baselines archiviert):**
1951 Prompts: 0 neue FP-Werte, 1 FP weg („Parteien“). 50 Dokumente,
gleicher Ingest, A/B mit gestashten Änderungen: **666 = 666 identisch**.
Salted 182/204 vorher = nachher (alle Misses = bekannte OCR-/Trennstrich-
Lücke, keiner durch Guard 5). Ledger bereinigt: 2 Datums-Einträge waren
seit dem Dotted-Date-Netz KORREKTE Detektionen (raus, mit Begründung),
„Ja riftborn“ ehrlich zurück auf open (feuert seit GLiNER wieder).

### 2026-11-25 — Straßennamen ohne Hausnummer (GLiNER-Label „place“)

**Befund:** „Herr Sandberg wohnt am Rehbergplatz.“ blieb in Produktion
lesbar. GLiNER vergibt für Straßen ohne Hausnummer meist „place“ statt
„address“, und „place“ ist ein Kontrast-Label, das nie emittiert wird.
„wohnt in der Poststraße“ (Label „address“) wurde dagegen geschwärzt.

**Fix:** ein „place“-Span mit Straßen-Endung, durchgehend großgeschrieben,
bekommt eine zweite GLiNER-Abfrage über ±120 Zeichen („street name“ gegen
„facility“, Floor 0,60) und wird bei Bestätigung zur ADDRESS. Derselbe Test
typt eine vom Cross-Check verworfene PERSON mit Straßen-Endung zur ADDRESS um.
Höchstens 8 Kandidaten je Anfrage (Review-Befund: 82 Straßen-Sätze in 1974
Zeichen kosteten sonst 42 Zweitabfragen, 0,5 s → 3,3 s).

**Zweite Regel, ohne Modell:** Steht „Rehbergplatz 4“ als Adresse im Text,
wird ein nacktes „Rehbergplatz“ im selben Text ebenfalls ADDRESS. Neben der
vollen Adresse bewertet der Hauptlauf die nackte Nennung nur mit „place“ 0,43,
die Zweitabfrage kommt dort gar nicht zum Zug.

| Messung (GLiNER an)                         | vorher | nachher |
| ------------------------------------------- | ------ | ------- |
| 20 synthetische Sätze, Straße ohne Nummer   | 4/20   | 19/20   |
| 40 synthetische Sätze, Alltagsnomen (FP)    | 0/40   | 1/40    |
| 50 echte Dokumente, geänderte Detektionen   | —      | +1 ADDRESS, 0 entfernt |
| 1951 echte Prompts, geänderte Detektionen   | —      | 0       |
| Salted (17 Texte), geänderte Detektionen    | —      | +3 ADDRESS, 0 entfernt |
| FP-Ledger (`test_realworld*.py`)            | grün   | grün, Reports zeilengleich |
| Corpus-Ratchet (`GLINER_ENABLED=1`)         | —      | grün    |

Der eine FP ist „Marktplatz“ (in vielen Orten selbst ein Straßenname), der
eine Miss „im Haus am Hafendamm“. Auf den echten Sets liefen 8 Zweitabfragen,
keine bestätigte; alle vier neuen ADDRESS-Werte kommen aus der zweiten Regel
und haben dieselbe Form: eine Straße, die im selben Dokument mit Hausnummer
steht und zusätzlich ohne (2 Vorkommen/1 mit Nummer, einmal 5/4). Kosten:
eine Zweitabfrage je Kandidat, lokal +20 ms (kurzer Satz) bis +60 ms je
Kandidat bei 1000 Zeichen; ohne Kandidat kein Aufruf.

**Verworfen, gemessen:** spaCy-POS (NOUN für beide Klassen), OOV (die meisten
Straßennamen sind im Vokabular), der place-Score des Hauptlaufs (Parkplatz
0,77–0,87 gegen Rehbergplatz 0,79–0,93) und drei andere Label-Paare.

### 2026-12-14 — Platzhalter ersetzt genau die Entität

**Befund:** sechs synthetische Texte über den Demo-Endpunkt. Drei Fehlerbilder:
Der Platzhalter verschluckte Text hinter der Entität („[EMAIL_1] it paid“
statt „[EMAIL_1]. mark it paid“, „Vers.-Nr. [PII_1] Anschrift“ ohne Punkt),
eine Person und das erste Wort der Firma wurden eine PERSON („[PERSON_2]
Fördertechnik GmbH“), und kleingeschriebene Namen und Orte blieben lesbar.

**Fix, vier Regeln:**

- Das Regex-Netz endet, wo die Entität endet: kein Schlusspunkt an einer
  Kennung oder internen URL. Eine E-Mail wird am ersten Punkt mit Leerraum
  geschnitten, wenn die Adresse davor laut Public-Suffix-Liste vollständig
  und ohne Leerraum geschrieben ist und nur ein Wort folgt. Alles andere
  bleibt ganz (OCR: „info@firma. corn“, „info@stadtwerke. koeln. de“).
- Personengrenze: Eine PERSON, die in die Nachbar-Entität hineinragt, fällt
  weg, wenn GLiNER den Nachbarn als Nicht-Person ≥ 0,80 wertet, der Nachbar
  über die PERSON hinausreicht und der Name selbst über eine eigene PERSON
  geschwärzt wird. Die Firma bleibt als Ganzes lesbar.
- Postleitzahl und Ort in einem „place“-Span („50667 köln“) werden ADDRESS.
- Kleingeschriebener Name hinter einem Artikel: In Text ohne Großschreibung
  greift die Determiner-Regel nicht bei zwei oder mehr Wörtern (Titel nicht
  gezählt), die GLiNER mit ≥ 0,90 wertet und die nicht mit einem Adjektiv
  beginnen.

| Messung (GLiNER an)                          | vorher  | nachher |
| -------------------------------------------- | ------- | ------- |
| 6 Demo-Texte, Fehlerbilder 1 und 2           | 3 von 3 | 0 von 3 |
| 6 Demo-Texte, kleingeschrieben lesbar        | 3       | 1 (UK-Adresse) |
| 1951 echte Prompts, Detektionen              | 521     | 521, 0 Texte geändert |
| 50 echte Dokumente, Detektionen              | 1021    | 1019, nichts neu geschwärzt |
| Salted (17 Texte), Gold getroffen            | 195/204 | 195/204 |
| FP-Ledger, feuernde Werte (Prompts/Dokumente) | 14 / 4  | 14 / 4  |
| Corpus-Ratchet (GLiNER an und aus)           | grün    | grün    |

Die zwei entfallenen Detektionen in den Dokumenten haben dieselbe Form: eine
einzelne Ziffer mit Punkt hinter einem „…Nr“-Label, die vorher an 19 Stellen
geschwärzt wurde. Im Corpus ändern sich 103 Fälle, alle gleich: der
Schlusspunkt steht jetzt hinter dem Platzhalter statt in ihm (98 INTERNAL_URL,
5 OTHER).

**Verworfen, gemessen:** die Determiner-Regel für alle Spans fallen zu
lassen. Auf den Prompts ändert das nichts, auf den 50 Dokumenten kommen 7
PERSON-Werte in 4 Dokumenten dazu, alle Adjektiv + Nomen hinter einem
Artikel.

**Offen:** die abgekürzte britische Adresse („12b st john's rd, apt 4, york
yo31 7ef“). GLiNER liefert dafür weder „address“ noch „place“, auch nicht
großgeschrieben. Ein Muster für britische Postleitzahlen ließe sich auf den
echten Sets nicht auf Falsch-Positive prüfen: keine in den Prompts, eine in
den Dokumenten.

### 2026-12-14 — Laufzeit des Regex-Netzes auf langen Läufen

**Befund:** Ein Muster, das an jeder Stelle eines Laufs aus eigenen Zeichen
beginnen kann („a.a.a.“ für einen Hostnamen, Ziffern für einen Betrag), liest
den Lauf von jedem Start aus bis zum Ende: quadratische Laufzeit. Das Netz lief
synchron im Event-Loop, eine Anfrage mit 50 000 Zeichen hielt den Prozess also
für die ganze Zeit an. Presidio bricht sein E-Mail-Muster nach 60 s ab und
meldet für den Text dann nichts: eine Adresse hinter dem Lauf blieb vom Netz
unerkannt.

**Fix:** Die betroffenen Muster (interner Host, E-Mail, Betrag, Presidios
E-Mail-Muster) haben eine zweite Alternative, die einen Lauf ab 64 Zeichen
überspringt, sobald feststeht, dass kein späterer Start in ihm treffen kann.
Das Kennungs-Muster liest Leerraum hinter dem Label eindeutig. Das JWT-Muster
steht für sich und überspringt sein erstes Segment; `_credentials` setzt es mit
den übrigen Schlüsseln wieder in die Reihenfolge, die ein gemeinsames Muster
liefert. Ob ein Label eine Adresse beansprucht, entscheidet eine binäre Suche
statt eines Vergleichs mit jedem Label. Das Netz läuft in einem Worker-Thread
wie spaCy und GLiNER.

| Text mit 50 000 Zeichen (nur das Netz)        | vorher  | nachher |
| --------------------------------------------- | ------- | ------- |
| „a.“ wiederholt                               | 31,0 s  | 0,03 s  |
| „Kundennummer “ + „1.“ wiederholt             | 30,3 s  | 0,92 s  |
| „a@“ + „b.“ wiederholt + „de. mark it paid“   | 17,1 s  | 0,06 s  |
| „a.“ wiederholt + „@x“                        | 113,1 s | 0,04 s  |
| Ziffern                                       | 267,4 s | 0,09 s  |
| „a-“ wiederholt                               | 22,4 s  | 0,03 s  |
| „eyJ-“ wiederholt                             | 0,45 s  | 0,02 s  |
| „Nr AB“ + Zeile mit PLZ und Ort, wiederholt   | 0,59 s  | 0,31 s  |
| normale Prosa                                 | 0,03 s  | 0,03 s  |

| Gleichheit alt/neu (Ausgabe des Netzes je Text) | Texte | abweichend |
| ----------------------------------------------- | ----- | ---------- |
| Synthetischer Corpus                            | 1663  | 0          |
| Golden-58                                       | 58    | 0          |
| Echte Prompts                                   | 1951  | 0          |
| Echte Dokumente                                 | 50    | 0          |
| Salted                                          | 17    | 0          |
| Zufallstexte, Skip ab 2 bzw. 3 Zeichen          | 2,3 Mio. | 0       |

Die 0,92 s in der zweiten Zeile sind Presidios Telefon-Erkennung
(`phonenumbers`, acht Regionen): linear, aber 20 bis 90 µs je Zeichen auf
ziffernreichem Text. Der langsamste gefundene Text („1/“ wiederholt, 50 000
Zeichen) braucht 4,6 s, vorher wie nachher. Im Thread blockiert das den
Event-Loop höchstens 20 ms. Offen: diese Zeit selbst zu begrenzen. Auf den
echten Sets ändert sich die Laufzeit des Netzes nicht
(Prompts 0,39 s → 0,38 s, Dokumente 0,81 s → 0,83 s), ebenso wenig eine
Detektion (Prompts 521, Dokumente 1019, FP-Ledger unverändert).

Der Thread hilft nur bei Python-Code wie der Telefon-Erkennung. Ein einzelner
`re`-Aufruf gibt den Interpreter nicht ab; vor ihm schützt allein, dass jedes
Muster linear bleibt. Der Laufzeit-Test misst das Netz deshalb zweimal, einmal
ohne die Telefon-Erkennung: hinter ihr verschwand der quadratische Anteil der
Label-Suche (Verhältnis 24 mit, 76 ohne, Grenze 64).

**Zweiter Befund, Leak:** Die Straßenzeile über einer PLZ wird in einem
Fenster von 120 Zeichen gesucht, ihre Position wurde aber ohne den Anfang der
Zeile mit den Label-Positionen im Text verglichen. Stand in den ersten Zeilen
eines Textes eine Kennung mit Label, galt eine Straße weiter unten als
„beansprucht“: Ort geschwärzt, Straße lesbar. Betroffen sind Straßen ohne
Straßen-Endung („Am Dünenwald 60“), die nur diese Regel findet. Fix: Die
Zeile trägt ihre Position im Text mit (`_lines_in_front_of`).

| Wirkung des Leak-Fixes         | vorher | nachher | Anmerkung                                     |
| ------------------------------ | ------ | ------- | --------------------------------------------- |
| Netz allein, echte Dokumente   | 809    | 810     | +1 ADDRESS in 1 von 50 Dokumenten             |
| Netz allein, Salted            | 596    | 597     | +1 ADDRESS, dieselbe Zeile                    |
| Netz allein, Corpus, Golden-58 | 1458   | 1458    | kein Text abweichend                          |
| Pipeline, echte Prompts        | 521    | 521     | kein Eintrag verändert                        |
| Pipeline, echte Dokumente      | 1019   | 1020    | +1 ADDRESS, kein Zeichen neu geschwärzt       |
| Pipeline, Salted               | 785    | 786     | Gold 195/204 unverändert                      |
| Pipeline, Corpus               | 3385   | 3386    | kein Fall mit gleichem Text verändert (\*)    |
| FP-Ledger (Prompts, Dokumente) | 37, 4  | 37, 4   | nichts neu ausgelöst                          |

(\*) Mit und ohne GLiNER. 32 der 1663 Fälle würfelt der Generator je Lauf neu
(IBAN ohne Seed); aus ihnen kommt die Differenz von 1.

In der Pipeline war die Straße dieses Dokuments schon von einer anderen Stufe
verdeckt; neu ist nur der Eintrag. Die übrigen Änderungen dieses Abschnitts
sind gegen den Stand ohne sie verglichen: 0 abweichende Texte auf allen fünf
Sets, 0 Abweichungen in 900 000 Zufallstexten für die Schlüssel-Muster.

Offen: Klebt der Wert einer Kennung an der Straße („Kunden-Nr.: 12345Dünenwald
60“), beansprucht das Label die ganze Zeile. Das war vorher so und setzt einen
fehlenden Zwischenraum voraus.

**Nebenbefund:** Die `regex`-Bibliothek, mit der Presidio arbeitet, braucht für
einen einzelnen fehlschlagenden Versuch von „erstes Zeichen, beliebig viele,
letztes Zeichen, @“ quadratische Zeit, wenn der Lauf vor dem „@“ auf einen
Punkt endet. Dieselbe Sprache mit dem Rest in einer optionalen Gruppe läuft
linear. Deshalb ist Presidios Muster umgeschrieben und nicht nur ergänzt; ein
Test vergleicht beide Formen und schlägt an, wenn Presidio sein Muster ändert.

### 2026-12-14 — Jede Schreibweise einer Nummer wird geschwärzt

**Befund:** mit synthetischen Werten über `scrub(..., use_llm=False)`
nachgestellt. Steht dieselbe Telefonnummer oder IBAN zweimal im Text, einmal
mit und einmal ohne Leerzeichen („0171 2468013“, „01712468013“), fasst
`_merge` beide über `_dedup_key` zu einem Eintrag zusammen und behält EINEN
Wert. `pseudonymize` sucht jeden Wert wörtlich im Text (`find_spans`), also
wurde nur die behaltene Schreibweise geschwärzt; die andere blieb lesbar, im
indizierten wie im typisierten Stil. Steht die bestbewertete Schreibweise
so gar nicht im Text, blieb die Nummer ganz lesbar.

**Fix:** `_merge` behält jede Schreibweise einer Entität, die bestbewertete
zuerst; nur wörtliche Wiederholungen (Groß-/Kleinschreibung egal) fallen
zusammen. `pseudonymize` vergibt Platzhalter und Berichtseintrag nach
`_dedup_key`: alle Schreibweisen bekommen denselben Platzhalter, der Bericht
hat einen Eintrag pro Platzhalter, so wie der Client ihn für die
Re-Hydrierung und das Zusammenfügen gestückelter Scrubs erwartet. Client,
`find_spans` und die gemeinsame Fixture bleiben unverändert. INSURANCE_ID
(KVNR, Rentenversicherungsnummer) vergleicht jetzt ebenfalls ohne
Leerzeichen; vorher bekam eine Nummer in zwei Schreibweisen zwei Platzhalter.
Andere Typen normalisieren den Schlüssel nicht, und alle anderen Dedups
(Netz, NER, GLiNER, Always-Redact) vergleichen wörtlich: Dort gab es die
Lücke nicht.

**Review:** Ein adversarialer Review fand kein neues Leck, aber einen Fehler
im PHONE-Schlüssel, den erst der gemeinsame Platzhalter sichtbar macht: Er
behielt nur Ziffern und „+“, also waren „0800 FLOWERS“ und „0800 PIZZAAA“
eine Entität und kämen in der Antwort beide als die erste zurück. Der
Schlüssel lässt jetzt nur Trennzeichen weg, Buchstaben bleiben. Ein Test
hält fest, dass zwei Nummern in je zwei Schreibweisen, im Text verschränkt,
jede ihren eigenen Platzhalter behalten.

| Messung (GLiNER an, gepaart, vorher = 91f939f) | vorher | nachher |
| ---------------------------------------------- | ------ | ------- |
| 1951 echte Prompts, Detektionen                | 521    | 522, 1 Text geändert |
| 50 echte Dokumente, Detektionen                | 1020   | 1022, 2 Texte geändert |
| Zeichen, die vorher geschwärzt waren und jetzt lesbar sind | – | 0 / 0 |
| FP-Ledger, feuernde offene Werte (Prompts/Dokumente) | 42 / 16 | 42 / 16, keiner neu |

Die drei geänderten Texte sind genau die Lücke, geprüft ohne die Werte zu
lesen: In einem Prompt und zwei Dokumenten stand eine Telefonnummer ein
zweites Mal in anderer Schreibweise und blieb lesbar; jetzt trägt sie den
Platzhalter der ersten. In den Dokumenten unterschieden sich die beiden
Schreibweisen nur in Leerzeichen und Trennzeichen. Im Prompt hatte die
nackte Nummer gegen einen PHONE-Wert mit Buchstaben im selben Text verloren
(etwa mit vorangestelltem „Tel.“), mit dem sie den alten Schlüssel teilte.
Die übrigen Änderungen der Zählung ändern keinen Text: −1 INSURANCE_ID (zwei Schreibweisen einer Nummer, jetzt ein Eintrag
unter einem Platzhalter), +3 PHONE in zwei Dokumenten (eine Nummer und ein
Wert mit Buchstaben teilen sich keinen Platzhalter mehr). Der Prüfer
vergleicht dafür den geschwärzten Text selbst: Der Bericht nennt pro
Platzhalter nur eine Schreibweise, ein Vergleich über die Werte sähe die
neu geschwärzten Stellen nicht. Läufe unter
`~/.quon/realworld/archive/2026-12-14-merge-spellings-*`; „after-v1“ ist
die erste Fassung vor dem Review, nur Dokumente (1019, ohne die drei PHONE).

**Offen, älter als diese Änderung (vom Review gefunden):**

- Eine IBAN mit Bindestrichen („DE89-3704-0044-0532-0130-00“) erkennt das
  Netz, und der Strukturfilter (`_IBAN_SHAPE_RE`, ohne „-“) wirft sie wieder
  weg: Sie bleibt ganz lesbar. *Behoben, siehe 2026-12-15 „IBAN mit
  Bindestrichen“.*
- Eine zweite Schreibweise, die kein Detektor meldet, bleibt lesbar: die
  kompakte Rentenversicherungsnummer neben der gespreizten (GLiNER an), die
  KVNR mit Leerzeichen hinter dem Buchstaben, die IBAN „DE 89 …“. IBANs mit geschütztem Leerzeichen
  oder Tab erkennt das Netz gar nicht. *Behoben, siehe 2026-12-15
  „Schreibweisen einer erkannten Nummer, die kein Detektor meldet“.*
- Die Ansichten, die zeigen, was geschwärzt wurde (Original im Chat,
  Vorschau der Dokument-Erkennung), markieren nur die gemeldete Schreibweise.
  Die anderen sind geschwärzt, sehen aber ungeschützt aus.
- Über die Stücke eines gestückelten Scrubs hinweg vergleicht der Client
  wörtlich (`mergeScrubPieces`): Dieselbe Nummer in zwei Schreibweisen in
  zwei Stücken bekommt zwei Platzhalter, beide geschwärzt. Die
  Never-Redact-Liste gibt nur die eingetragene Schreibweise frei; eine andere
  Schreibweise derselben Nummer bleibt geschwärzt.

### 2026-12-15 — IBAN mit Bindestrichen

**Befund:** mit synthetischen Werten nachgestellt. Eine IBAN mit
Bindestrichen zwischen den Gruppen („DE89-3704-0044-0532-0130-00“,
„GB82-WEST-1234-5698-7654-32“) fand das Netz, denn Presidios Erkennung
erlaubt zwischen den Gruppen ein Leerzeichen oder einen Bindestrich. Der
Strukturfilter (`_IBAN_SHAPE_RE`) kannte nur Leerzeichen und warf den Wert
als unmögliche IBAN wieder weg: Die IBAN ging ganz lesbar raus.

**Fix:** Der Filter liest Bindestriche und jeden anderen Leerraum als
Leerzeichen und prüft dann dieselbe Form wie vorher; er lässt also nur mehr
durch, nie weniger („____________“ fällt weiter weg). Der IBAN-Schlüssel
in `_dedup_key` lässt auch Bindestriche weg, so teilt die Schreibweise mit
Bindestrichen den Platzhalter der gespreizten. INSURANCE_ID behält ihre
Bindestriche: In einer Kennung mit Label („VN-12-345“) gehören sie zur
Nummer.

| Messung (GLiNER an, vorher = 93d77be)                | vorher  | nachher |
| ---------------------------------------------------- | ------- | ------- |
| 1951 echte Prompts, Detektionen                      | 522     | 522, 0 Texte geändert |
| 50 echte Dokumente, Detektionen                      | 1022    | 1022, 0 Texte geändert |
| FP-Ledger, feuernde offene Werte (Prompts/Dokumente) | 42 / 16 | 42 / 16 |

Die echten Sets enthalten keine IBAN mit Bindestrichen; der Fix ändert dort
nichts, und weil der Filter nur mehr durchlässt, kann er dort nichts neu
lesbar machen. Läufe unter `~/.quon/realworld/archive/2026-12-15-iban-hyphen-after`
(vorher: `2026-12-14-merge-spellings-after-v2`).

### 2026-12-15 — Schreibweisen einer erkannten Nummer, die kein Detektor meldet

**Befund:** mit synthetischen Werten nachgestellt. Die Zusammenführung
platziert jede Schreibweise, die irgendein Detektor meldet. Meldet keiner
die zweite, bleibt sie neben der geschwärzten ersten lesbar: die KVNR mit
Leerzeichen hinter dem Buchstaben („T 803541721“ neben „T803541721“), die
IBAN mit Leerzeichen hinter dem Ländercode („DE 89 3704 …“; Presidios
Muster erlaubt dort keins), die kompakte Rentenversicherungsnummer neben
der gespreizten (mit GLiNER; ohne findet heute keiner die Nummer). Eine
IBAN mit geschütztem, schmalem geschütztem, Ziffern- oder
Achtelgeviert-Leerzeichen oder Tab zwischen den Gruppen erkannte das Netz
gar nicht, auch allein nicht: Presidios Muster kennt nur „ “ und „-“.

**Fix, zwei Teile:**

- Eine erkannte IBAN, INSURANCE_ID oder Telefonnummer wird im selben Text
  in anderen Schreibweisen gesucht: dieselben Zeichen, dazwischen bis zu
  drei Trennzeichen (IBAN: Leerraum und Bindestrich, auch über einen
  Zeilenumbruch; INSURANCE_ID: Leerzeichen; Telefon: Leerzeichen, „-“,
  „.“, „/“, Klammern), höchstens halb so viele Lücken wie Zeichen, und
  nichts an den Enden, was zu einem Wort oder einer längeren Nummer gehört
  (auch nicht über ein Trennzeichen: „030-1234567-00“, „1.234.567,00“).
  Das sind nur Zeichen, die `_dedup_key` ignoriert; eine gefundene
  Schreibweise bekommt also immer den Platzhalter ihrer Nummer. Gesucht
  wird erst ab einer gewissen Länge (IBAN 15 Zeichen, INSURANCE_ID 8 mit
  einer Ziffer, Telefon 9 Ziffern), nie mit einem Telefonwert, der
  Buchstaben trägt („Tel. 0171 …“ ist ein Label), und keine
  Telefon-Schreibweise, die ein Datum enthält. Läuft nach allen Gates,
  nach der Never-Redact-Liste und der Typ-Auswahl: Eine Nummer auf der
  Liste behält ihre Schreibweisen, eine Schreibweise auf der Liste bleibt
  lesbar. Zeit: höchstens 64 Nummern pro Typ und 256 Stellen pro Nummer,
  also linear in der Textlänge; ein Test vergleicht 4.000 mit 64.000
  Zeichen. Schalter: `number_spelling_propagation`.
- Die IBAN-Regel des Netzes liest zusätzlich eine gleich lange Kopie des
  Textes, in der diese Leerzeichen und Tabs „ “ sind, und schneidet jeden
  Treffer an derselben Stelle aus dem Original. Nur die IBAN-Regel: Ihre
  Länge pro Land und die Prüfziffer verwerfen einen Treffer, der in die
  nächste Tabellenzelle läuft.

**Review (security-tester) der ersten Fassung, vor dem Push behoben:**
Die erste Fassung ließ das ganze Netz auf der Kopie laufen. Ein Tab ist in
aus Excel oder dem Online-Banking kopierten Tabellen das Zellende; als
Leerzeichen gelesen hängte die Telefonregel die Nachbarzelle an, der
Kandidat fiel durch die Prüfung, und die Nummer blieb lesbar. Ohne NER
blieben so in 951 synthetischen Tabellenzeilen 274 Werte lesbar (vorher 0),
mit NER bekam eine Nummer zwei Platzhalter und eine Zelle verschwand.
Außerdem war das Ausschneiden quadratisch, die Suche lief vor der
Never-Redact-Liste, und ein Treffer konnte in eine längere Nummer laufen.
Mit dieser Fassung: dieselben 951 Zeilen, mit und ohne NER, Wort für Wort
wie vorher, und 1080 Zeilen mit anderen Typen neben Tab- und
NBSP-Zellen ebenso. Die Testfälle stehen in `tests/test_number_spellings.py`.

| Messung (GLiNER an, vorher = 7b712a8)                | vorher  | nachher |
| ---------------------------------------------------- | ------- | ------- |
| 1951 echte Prompts, Detektionen                      | 522     | 522, 0 Texte geändert |
| 50 echte Dokumente, Detektionen                      | 1022    | 1022, 0 Texte geändert |
| FP-Ledger, feuernde Werte (Prompts/Dokumente)        | 6+36 / 3+13 | 6+36 / 3+13 |

In den echten Sets steht keine Nummer zweimal in verschiedener
Schreibweise, die nur diese Suche findet, und keine IBAN mit Tab oder
geschütztem Leerzeichen; 12 Dokumente und 1 Prompt enthalten geschützte
Leerzeichen, 1 Dokument und 2 Prompts Tabs, ohne Änderung. Der Ledger ist
während der Messung gewachsen (`session/person-article-guard` hat 6 Prompt-
und 3 Dokument-FPs als behoben eingetragen); vorher und nachher wurden
gegen denselben Ledger gezählt, beide feuern dieselben Werte, und
`test_realworld*` schlägt auf jedem Branch ohne diesen Fix an. Läufe unter
`~/.quon/realworld/archive/2026-12-15-known-spellings-after-v2` (vorher:
`2026-12-15-iban-hyphen-after`; `-v1` ist die erste, verworfene Fassung,
mit demselben Ergebnis auf den echten Sets).

**Offen:**

- Eine Telefonnummer mit geschütztem oder schmalem Leerzeichen erkennt das
  Netz weiter nicht, solange dieselbe Nummer nicht anders geschrieben
  daneben steht.
- Die Never-Redact-Liste vergleicht den ganzen Wert: Steht „0800 1234567“
  darauf und findet das Netz „0800 / 123 45 67“ selbst, wird diese
  Schreibweise geschwärzt (war schon vorher so).
- Eine Schreibweise in einem anderen Stück einer langen Nachricht (über
  12.000 Zeichen teilt `scrubChunked.ts`) wird nicht gefunden.

### 2026-12-14 — Rentenversicherungsnummer ohne Label, E-Mail mit angeklebter Telefonnummer

**Befund:** zwei Lücken, mit synthetischen Werten nachgestellt. (1) Die
Rentenversicherungsnummer (12 Zeichen: Bereichsnummer, Geburtsdatum TTMMJJ,
Anfangsbuchstabe des Geburtsnamens, Seriennummer, Prüfziffer) wurde nur mit
Label gefunden, und dann als OTHER über die „…nummer“-Regel. In einer Zeile
der Lohnabrechnung ohne Label blieb sie lesbar, kompakt wie mit Leerzeichen
(„65 170839 J 003“). (2) Hängt die Textextraktion eine Telefonnummer ohne
Leerzeichen an eine E-Mail („max.muster@example.org01701234567“), wurde
keins von beiden erkannt. Selbst eine richtige Detektion hätte nichts
geschwärzt: `find_spans` verlangte an beiden Rändern eine Wortgrenze.

**Fix:**

- Eine Regel im Netz: zwei Ziffern, sechs Ziffern, Großbuchstabe, drei
  Ziffern, in jeder Lücke bis zu drei Leerzeichen. Gemeldet wird nur, was die
  Prüfziffer nach § 2 Abs. 6 VKVV besteht (Buchstabe als zweistellige
  Position im Alphabet, Gewichte 2,1,2,5,7,1,2,1,2,1,2,1, Quersummen, mod 10),
  als INSURANCE_ID. Geburtsdatum und Bereichsnummer bleiben ungeprüft: Die
  VKVV überlässt unbelegte Geburtsdaten und verbrauchte Seriennummern den
  Trägern, und eine vergebene Nummer wird nie berichtigt (§ 3). Auch die
  Bereichsnummer eines längst fusionierten Trägers steht noch auf
  Lohnabrechnungen.
- Angeklebte Felder: Das Netz liest eine Kopie des Textes mit einem
  Leerzeichen an jeder Naht, an der eine Adresse auf eine existierende TLD
  endet (Public-Suffix-Liste oder reserviert) und direkt eine Ziffer folgt.
  So sieht jede Regel das nächste Feld, nicht nur die Telefon-Erkennung:
  auch eine angeklebte PLZ mit Ort, ein Datum, eine Rentenversicherungsnummer.
  „rails@7.1.0.beta1“ öffnet keine Naht („beta“ ist keine TLD), und
  „example2.de“ bleibt eine Domain (hinter den Ziffern folgen Punkt und
  Buchstabe).
- `find_spans` und sein Spiegel im Client (`redactSpans.ts`): Hinter einer
  Adresse, die auf ihre TLD endet, darf direkt eine Ziffer stehen, und ein
  Wert, der mit einer Ziffer beginnt, darf direkt hinter so einer Adresse
  stehen, auch wenn ein Scanner die Adresse gespreizt hat („example. org“,
  dann nur mit kleingeschriebener TLD). Der Client sucht nach einem
  verworfenen Treffer einen Codepunkt weiter, nicht erst hinter dessen Ende:
  Vorher übersah er einen gültigen Treffer, der darin beginnt („a-a“ in
  „xa-a-a“, das Backend findet (3, 6)).

**Review:** Ein adversarialer Review der ersten Fassung (Ziffern hinter dem
Schnitt nur an die Telefon-Erkennung, Schnitt im E-Mail-Muster) fand vier
Fehler, alle mit Test behoben: Der Client lief bei einem Wert, der mit einem
Astral-Zeichen beginnt, endlos (ein Schritt um eine UTF-16-Einheit landet in
einem Surrogat-Paar, `exec` springt an dessen Anfang zurück); sein Blick
zurück nach dem „@“ war unbegrenzt, also quadratisch (500 000 Zeichen „a1 “:
21,5 s, jetzt 22 ms); eine gespreizte Adresse mit angeklebter Nummer wurde
erkannt, aber nicht platziert; Versionsangaben wie „rails@7.1.0.beta1“ wurden
zur E-Mail. Der Laufzeit-Test für `find_spans` war leer: Er erreichte den
Blick zurück nie.

| Messung (GLiNER an)                                  | vorher  | nachher |
| ---------------------------------------------------- | ------- | ------- |
| 1951 echte Prompts, Detektionen                      | 521     | 521, 0 Texte geändert |
| 50 echte Dokumente, Detektionen                      | 1020    | 1023, kein Zeichen neu lesbar |
| Salted (17 Texte), Gold getroffen                    | 195/204 | 195/204 (Detektionen 786 → 789) |
| FP-Ledger, feuernde offene Werte (Prompts/Dokumente) | 42 / 16 | 42 / 16, keiner neu |
| Corpus-Ratchet, GLiNER aus und an                    | grün    | grün, 0 Fälle mit gleichem Text verändert |

Die drei neuen Detektionen in den Dokumenten sind genau die beiden Lücken,
geprüft ohne die Werte zu lesen: eine Rentenversicherungsnummer an fünf
Stellen einer Serie von Lohnabrechnungen (Bereichsnummer aus der Anlage zur
VKVV, gültiger Tag und Monat, das eigene Geburtsdatum steht in derselben
Zeile), und eine E-Mail mit angeklebter zwölfstelliger Telefonnummer, zweimal
im selben Dokument. Salted zeigt dieselben zwei Formen. Im Corpus würfelt
der Generator 32 der 1663 Fälle je Lauf neu; die übrigen 1631 sind mit und
ohne GLiNER Zeichen für Zeichen gleich geschwärzt. Erste und endgültige
Fassung liefern auf Prompts und Dokumenten dieselben Detektionen.

| Laufzeit, CPU, gepaart auf dem Mac           | vorher   | nachher        |
| -------------------------------------------- | -------- | -------------- |
| Netz, 400 / 4000 / 50 000 Zeichen            | 2,6 / 19,3–19,5 / 236–237 ms | 2,6–2,7 / 19,3–19,4 / 235–237 ms |
| `find_spans` über die Detektionen des Netzes | 0,07 / 0,56 / 8,4 ms | 0,05 / 0,33 / 5,4 ms |
| 50 000 Zeichen „a@b.cd1 “ (Netz)             | 0,13 s   | 0,23 s, linear |

`find_spans` wird schneller, weil ein Wert, der mit einer Ziffer beginnt,
kein Lookbehind mehr im Muster trägt. Die letzte Zeile ist der teuerste
gefundene Text: 6250 Nähte, je ein Nachschlagen in der Suffix-Liste.

**Offen:** eine Nummer mit kleinem Buchstaben (OCR) und andere Gruppierungen
(„65-170839-J-003“). An einen Buchstaben geklebte Felder
(„…example.orgTel.: 0170…“) und großgeschriebene Adressen bleiben, wie sie
waren. Älter als diese Änderung: `_merge` führt PHONE und IBAN ohne
Leerzeichen zusammen und behält EINEN Wert; stehen „0170 1234567“ und
„01701234567“ im selben Text, bleibt der zweite lesbar.

### 2026-12-15 — Rentenversicherungsnummer in weiteren Schreibweisen, Felder an Großbuchstaben, Adressen in Großbuchstaben

**Befund:** die offenen Punkte des Eintrags davor, mit synthetischen Werten
nachgestellt. Ohne Label blieb die Rentenversicherungsnummer lesbar, wenn der
Buchstabe klein geschrieben ist („65170839j003“), Bindestriche die Gruppen
trennen („65-170839-J-003“) oder die Prüfziffer abgesetzt steht, wie im
Glossar der Deutschen Rentenversicherung („65 170839 J 08 8“). Klebt die
Textextraktion das nächste Feld als Wort an eine Adresse
(„max.muster@example.orgTel.: 0170 …“), blieb die Adresse lesbar, und in
Großbuchstaben („MAX.MUSTER@EXAMPLE.ORG01701234567“) wurde gar nichts
geschwärzt. In den echten Dokumenten steht eine Adresse genau dieser Form
zweimal; an einer Stelle war sie lesbar.

**Fix:**

- Rentenversicherungsnummer: Buchstabe groß oder klein; jede Lücke ist leer,
  hat bis zu drei Leerzeichen oder einen Strich (auch einen Gedankenstrich aus
  dem Satz); die abgesetzte Prüfziffer nur, wenn alle Lücken Leerzeichen sind.
  Die Gruppen bleiben fest: Eine Lücke zwischen beliebigen Zeichen träfe
  „1200 1800 x 600“, dessen Prüfziffer gültig ist. Die Beispielnummern der
  DRV („65 170839 J 08 8“, „33 160894 W 098“) bestehen die Prüfziffer nicht
  (Quersummen 51, Prüfziffer 1) und bleiben lesbar.
- Naht: In der Kopie, die das Netz liest, steht an jeder Naht jetzt ein
  Zeilenumbruch statt eines Leerzeichens, also genau das, was die
  Textextraktion verloren hat. Die Regeln lesen zeilenweise, kein Treffer
  läuft über eine Naht. Die Naht öffnet sich jetzt auch, wo ein Großbuchstabe
  (Ä, Ö, Ü eingeschlossen) auf den letzten Kleinbuchstaben einer existierenden
  TLD folgt, wo ein großgeschriebenes Wort auf eine TLD in Großbuchstaben
  folgt („ORGAm Markt“), und vor einer Ziffer hinter einer TLD in
  Großbuchstaben. Nicht im Code, wo „.to“ und „.is“ TLDs sind: hinter Kotlins
  this@ oder super@ vor einem großgeschriebenen Klassennamen
  („this@MainActivity.toString()“) und beim Matrixprodukt mit Leerzeichen
  („x @ self.toTensor()“). Ein Postfach namens super bleibt eine Adresse.
  Ein erster Wächter, der nur ganz klein geschriebene Domains zuließ, hätte
  die Adresse aus den echten Dokumenten weiter übersehen und sonst nichts
  verhindert. Er ist verworfen.
- `find_spans` und `redactSpans.ts`: Hinter einer Adresse darf ein Wert direkt
  beginnen, wenn er dort anfängt, wo die Adresse enden darf, und die Adresse
  darf dort enden. `find_spans` prüft die Wortgrenze vor dem Wert als
  Lookbehind hinter dessen erstem Zeichen: Vor dem Wert prüft die Suche sie
  an jeder Stelle des Textes, und die meisten Stellen folgen auf einen
  Buchstaben. Steht kein „@“ im Text, gilt das alte Muster.

**Review:** Ein adversarialer Review des Entwurfs fand drei Fehler, alle mit
Test behoben. Erstens las die Straßenregel über das eingefügte Leerzeichen
den Domainteil in die Straße („Talbach.de Am Dünenwald 60“); den Wert gibt es
im Text nicht, also blieb die Straße lesbar. Das ist der Grund für den
Zeilenumbruch. Zweitens ließ die Prüfziffer Ziffern in voller Breite
(„６５１７０８３９J００３“) durch das Muster und strich sie dann weg: ein
IndexError, der den Scrub abbricht und das Senden sperrt. Drittens stand der
Lookbehind hinter dem ganzen Wert, und auf einem Lauf aus einem Buchstaben
war das quadratisch: 100 000 „a“ in 200 000 kosteten 11,6 s statt 0,08 s.
Gefunden hat der Review auch die beiden Code-Fälle und die Adresse in
Großbuchstaben vor einem großgeschriebenen Wort. Über 120 000 zufällige Fälle
weichen Backend und Client nur in den zwei bekannten Klassen voneinander ab
(Astral-Zeichen am Rand, İ/ı), und beide sind sicher: Entweder sperrt der
Client das Senden, oder das Backend schwärzt mehr. Ohne „@“ im Text liefert
`find_spans` dasselbe wie a663333.

| Messung (GLiNER an)                                  | vorher (a663333) | nachher |
| ---------------------------------------------------- | ---------------- | ------- |
| 1951 echte Prompts, Detektionen                      | 521     | 521, 0 Texte geändert |
| 50 echte Dokumente, Detektionen                      | 1023    | 1025: 1 Dokument, 24 Zeichen neu geschwärzt, keins neu lesbar |
| Salted (17 Texte), Gold getroffen                    | 195/204 | 195/204, Detektionen gleich |
| FP-Ledger, feuernde Werte (Prompts/Dokumente)        | 42 / 16 | 42 / 16, keiner neu |
| Corpus-Ratchet, GLiNER aus und an                    | grün    | grün, 0 vergleichbare Fälle verändert |

Die zwei neuen Detektionen sind die Adresse aus dem Befund, an beiden Stellen
(einmal mit den Ziffern einer davor geklebten Nummer). Die neuen
Schreibweisen der Rentenversicherungsnummer kommen in den echten Sets nicht
vor: 0 Kandidaten jeder neuen Gruppierung, die 5 Kandidaten der alten Form
sind die bekannte Lohnabrechnungsserie. Der Gewinn liegt also in den
synthetischen Tests, und die echten Sets zeigen, dass er nichts kostet.

Beide Realwelt-Tests enden mit rc=1, und das liegt nicht an diesem Stand:
`labels.json` hat seit dem 15.12., 08:58, neun PERSON-Werte in den Listen der
behobenen Fehlalarme, deren Fix auf `session/person-article-guard` liegt. Der
Stand a663333 feuert dieselben neun Werte; mit jenem Branch verschwindet der
Fehler.

| Laufzeit, CPU, gepaart auf dem Mac                       | vorher        | nachher       |
| -------------------------------------------------------- | ------------- | ------------- |
| Netz, 4000 / 50 000 Zeichen                              | 19,1–19,2 / 232–233 ms | 19,2–19,3 / 234–235 ms |
| `find_spans` über die Detektionen des Netzes, 4000 / 50 000 | 0,33 / 5,3–5,4 ms | 0,19 / 2,8 ms |
| `find_spans`, 10 Werte (Namen, Straße, Mail, Nummern), 4000 / 50 000 | 0,32 / 3,9 ms | 0,21 / 2,4 ms |
| `find_spans`, Lauf aus „a“, 50 000 / 200 000 Zeichen      | 0,008 / 0,077 s | 0,008 / 0,078 s |
| Netz, 50 000 Zeichen „a@b.cdAb “ (teuerste Naht vor Großbuchstaben) | 0,04 s | 0,07 s, linear |

**Offen:** Ziffern, die vor dem lokalen Teil kleben („…123456info@…“), nimmt
die E-Mail mit; lesbar bleibt nichts, aber die Nummer wird nicht als Telefon
erkannt. Eine Adresse in Großbuchstaben vor einem Wort in Großbuchstaben
(„INFO@X.DETEL“) und ein klein geschriebenes Wort an einer Adresse
(„…orgtel“) bleiben, wie sie waren; „.organic“ ist eine TLD, die Grenze ist
dort nicht zu erkennen. Schrägstriche, Punkte und „TT MM JJ“ als Trenner:
keine Quelle, kein Vorkommen. Formulare mit Kästchen, in denen jedes Zeichen
einzeln steht, ebenso. Mit dem kleinen Buchstaben trifft die Regel etwa jede
zehnte 12-stellige Hex-ID der Form 8 Ziffern, Buchstabe, 3 Ziffern
(Container-IDs), also rund eine von 5000 IDs. `always_redact` hat keine
Grenze für Anzahl und Länge, und seine Werte laufen synchron im Scrub.

## PERSON: Pronomen, Rollen-Nomen und eigene Platzhalter (2026-12-15)

Gepaart gemessen, `91f939f` gegen `session/person-article-guard`, GLiNER an,
LLM aus, alles lokal. Öffentliche und synthetische Sets über den
Vergleichs-Harness (`tests/compare_detectors.py` aus `session/compare-guardrail`,
Sets unter `~/.quon/realworld/runs/2026-12-14-compare-guardrail/sets`), die
echten Sets zusätzlich über beide Realworld-Suites. Echte Sets nur als Zahlen.

| Set | Namen verdeckt | falsche PERSON | Anmerkung |
| --- | --- | --- | --- |
| TAB (60 EGMR-Urteile) | 479 → 478 / 495 | 181 → 5 Stellen (21 → 5 Werte) | verloren: „Lord Chief Justice“ |
| Corpus | 1475 / 1478 | 3 → 3 | 0 Texte verändert |
| Golden | 73 / 73 | 3 → 3 | 0 Texte verändert |
| Stress | 36 / 42 | 0 → 0 | 0 Texte verändert |
| Samples | 17 / 17 | 0 → 0 | 0 Texte verändert |
| Salted | 34 / 42 | 203 → 148 Stellen | Gold unverändert |
| Echte Dokumente, Harness | – | 358 → 297 Stellen | 3 Werte weg, 2 neu |
| Echte Prompts, Harness | – | 578 → 547 Stellen | 8 Werte weg, 3 neu |
| Realworld-Suite Dokumente | – | PERSON 152 → 150 | |
| Realworld-Suite Prompts | – | PERSON 365 → 356 | |

Auf TAB verliert das Set außerdem 27 Stellen anderer Gold-Kategorien
(1022 → 995 / 2588): „Secretary of State“ (ORG) und „aunt“ (OTHER). TAB
markiert sie als Quasi-Identifikatoren; QUON hat sie bisher nur nebenbei als
PERSON geschwärzt.

Stichprobe der Handprüfung (je 40 PERSON, die ein zweites Modell nicht
bestätigt, „QUON only vs veto“): Dokumente 36 Ledger-Werte → 15 noch
geschwärzt, die 4 übrigen alle behalten; Prompts 29 → 21, die 11 übrigen alle
behalten. Von den 36 verbliebenen Fehlern stehen 31 nie hinter dem eigenen
Artikel, sondern allein, und der deutsche Tagger nennt sie Eigennamen. Das
prüft dieses Gate nicht.

Vier Ursachen, vier Änderungen:

1. **Sprachwahl.** Ein Umlaut im Namen eines Richters schickte 21 der 60
   englischen Urteile an das deutsche Modell. Das liest „he“ und „the
   applicant“ als PROPN, und jede Grammatikprüfung lässt sie durch. Allein
   diese Änderung bringt TAB von 181 auf 24 falsche Namen. Der Umlaut entscheidet
   jetzt nur noch, wenn der Text nicht klar englische Prosa ist (≥ 20 englische
   Funktionswörter, ≥ 5 pro Umlaut, ≥ 20 pro deutschem Funktionswort).
2. **Nominalphrasen-Gate** (`person_noun_phrase_guard`, vor dem Cross-Check):
   Subjektpronomen fallen ohne Titel davor; ein Wert hinter dem eigenen Artikel
   fällt, sobald er einmal so steht, außer Titel, Namensfeld, längerer Name,
   spaCy PER, unbekanntes Wort oder deutsches PROPN sprechen irgendwo für ihn.
   Eine Mehrheitsabstimmung reicht hier nicht: ein Rollen-Nomen steht meist ohne
   Artikel (Formularfeld, Überschrift).
3. **Ganze Wörter** in der GLiNER-Abstimmung: sie zählte „he“ in „the“ mit.
4. **Platzhalter**: `pseudonymize` ersetzt nichts mehr innerhalb von
   „[PERSON]“, „[PERSON_2]“, „[DATUM]“.

Neu geschwärzt: 2 Dokument-Werte (aus Punkt 3; kein Name laut Faker und spaCy,
vermutlich Fehlalarme) und 3 Prompt-Werte (aus Punkt 1; unbekannte Wörter für
das englische Modell, 2 davon spaCy PER). Je einmal, ungeprüft, Liste privat im
Lauf-Ordner. Ledger: 6 Prompt- und 3 Dokument-Werte von „offen“ nach
„behoben“, von beiden Suites bestätigt. Latenz: `SCRUB_LATENCY.md`, 2026-12-15.

Bekannte Verluste aus der Gegenprüfung mit injizierten Claims: ein englischer
Vorname hinter „the“ („the Grace“) und ein Nachname, der auch ein Nomen ist,
dessen einziger Titel nicht im Titelmuster steht („Richter Kaiser … der
Kaiser“).

## Zusammengeführter Stand gegen den Live-Stand (2026-12-15)

**Gemessen:** die vier Erkennungszweige dieses Abschnitts (Rollen-Nomen,
Rentenversicherungsnummer und angeklebte Felder, Kennungen nach Label und Form,
Schreibweisen einer Nummer) in einem Baum, gegen den Code, der live läuft
(`ff7d3a6`). Beide Läufe mit GLiNER, über dieselben acht Sets und mit derselben
Bewertungsregel (`tests/compare_detectors.py`).

| Set | Live | Zusammengeführt |
|---|---|---|
| Corpus, 1663 Texte, verdeckte Werte | 2833/2836 | 2833/2836, kein Text geändert |
| Golden-58, verdeckte Werte | 246/246 | 246/246, kein Text geändert |
| Samples, Stress-Set, verdeckte Werte | 45/50, 84/94 | 45/50, 84/94, kein Text geändert |
| Gesalzene Dokumente, 191 Werte | 179 | 179 |
| TAB, PERSON verdeckt | 479/495 | 478/495 |
| TAB, PERSON auf Nicht-Namen | 181 Stellen, 21 Werte | 5 Stellen, 5 Werte |
| 50 echte Dokumente, Schwärzungen | 1444 | 1404: 31 Stellen neu, 75 nicht mehr |
| 1951 echte Prompts, Schwärzungen | 787 | 758: 6 Stellen neu, 35 nicht mehr |
| Realworld-Suite, Detektionen | Dokumente 1020, Prompts 521 | 1034 und 514, beide grün |
| Behobene FPs aus `labels.json`, die anschlagen | Prompts 7, Dokumente 3 | 1 und 0 |
| Corpus-Ratchet mit GLiNER, 1620 Fälle | – | 2833/2836 (PERSON 1475/1478), FP 0 |

Der eine verlorene TAB-Wert ist „Lord Chief Justice“, ein Amt ohne Namen.
Stress-Set und gesalzene Dokumente gewinnen nichts: Namen über einem
Zeilenumbruch oder OCR-Schaden und IBANs mit Trennstrich am Zeilenende
bleiben offen.

**Was auf den echten Sets nicht mehr geschwärzt wird:** 105 PERSON-Stellen,
davon 103 geprüfte Falsch-Positive aus `labels.json`, ein Pronomen und ein
Span, der über ein Anführungszeichen reichte. Fünf Stellen anderer Typen:
viermal der Anfang des nächsten Labels hinter einer USt-IdNr., einmal das
Kürzel von Versicherungsbedingungen in Klammern. Kein Name und keine Nummer
ist neu lesbar.

**Zwei Zweige zusammen:** Das Netz meldet die zwanzig Ziffern einer deutschen
IBAN allein, wo „DE“ abgesetzt steht. Die Ausnahmeliste vergleicht ganze
Werte, also wurde eine IBAN von der Liste in der Schreibweise „DE 89 3704 …“
zu „DE [IBAN_1]“. Die Ziffern folgen jetzt dem Eintrag ihrer IBAN
(`_completes_an_allowed_iban`). Offen bleibt: Eine IBAN von der Liste wird in
einer anderen Schreibweise, die ein Detektor ganz meldet
(„DE89370400440532013000“), geschwärzt. Im Live-Stand blieb sie in derselben
Probe lesbar.

**Laufzeit:** abwechselnd auf derselben Maschine gemessen. Golden-58 p50
164 bis 169 ms live, 157 bis 162 ms zusammengeführt; 50 echte Dokumente
113,4 s gegen 109,7 s; das Latenz-Set 228,2 s gegen 228,3 s. Kein Unterschied
außerhalb der Streuung. Der Vergleich mit dem Lauf vom Vortag zeigte den
neuen Stand dreimal schneller; das war die Last des Vortags, nicht der Code.

Läufe: `~/.quon/realworld/runs/2026-12-15-release-candidate/`, Berichte der
Realworld-Suite archiviert unter
`~/.quon/realworld/archive/2026-12-15-release-candidate`.

## Übertragung auf zurückgehaltene Dokumente (2026-12-16)

**Frage:** Verallgemeinern die Regeln des zusammengeführten Stands, oder passen
sie nur auf die Dokumente, an denen sie geschrieben wurden?

**Gemessen:** der Live-Code (`ff7d3a6`) gegen den zusammengeführten Stand, beide
mit GLiNER, auf den 50 Entwicklungsdokumenten und auf den 38 zurückgehaltenen
Dokumenten (keine Überschneidung, seit August gegen keine Regel abgestimmt).
Gezählt werden Stellen, die nur einer der beiden Stände schwärzt. Eine bloß
verschobene Grenze zählt nicht, deshalb stehen hier 29 statt der 31 neuen
Stellen aus dem Abschnitt oben. Aus dem zurückgehaltenen Satz wurden nur Zahlen
gelesen, kein Wert und kein Dateiname.

| Änderung durch den zusammengeführten Stand | Entwicklung (376.316 Zeichen) | Zurückgehalten (363.039 Zeichen) | Verhältnis der Raten |
|---|---|---|---|
| neu geschwärzt, alle Typen | 29 in 14 Dokumenten | 25 in 12 Dokumenten | 0,89 |
| davon PERSON | 9 | 8 | 0,92 |
| davon INSURANCE_ID | 5 | 8 | 1,66 |
| davon IBAN | 5 | 3 | 0,62 |
| davon OTHER | 3 | 4 | 1,38 |
| davon TAX_ID | 2 | 2 | 1,04 |
| davon EMAIL | 3 | 0 | 0 |
| davon PHONE | 2 | 0 | 0 |
| nicht mehr geschwärzt, PERSON | 70 | 20 | 0,30 |
| nicht mehr geschwärzt, INSURANCE_ID | 1 | 0 | n. a. |

Gegen die Liste der geprüften Falschtreffer des zurückgehaltenen Satzes
(98 Werte): der Live-Code schwärzt davon 37, der zusammengeführte Stand 34,
kein Wert kommt neu hinzu. Von den 20 PERSON-Stellen, die nicht mehr geschwärzt
werden, stehen 18 auf dieser Liste. Die übrigen 2 sind dasselbe großgeschriebene
Wort; es wurde nicht angesehen, damit der Satz zurückgehalten bleibt.

**Lesart:**

- Regeln mit einer Definition (Format und Prüfziffer, Label und Form des Werts)
  greifen auf beiden Sätzen etwa gleich oft. Das sind die Kennungen.
- Die Reparaturen einzelner Layouts (E-Mail-Adresse mit angeklebtem Feld,
  Vorwahl in Klammern) greifen auf dem zurückgehaltenen Satz kein einziges Mal.
- Der Wächter gegen falsche Namen räumt fast alle Falschtreffer ab, aus denen
  er gebaut wurde, auf dem zurückgehaltenen Satz aber nur 3 von 37. Die falschen
  Namen dort sind schlicht andere Wörter.

**Empfehlung für künftige Änderungen** (noch nicht beschlossen): Eine Regel
kommt nur in den Code, wenn sie eine Definition umsetzt und auf dem
zurückgehaltenen Satz ähnlich oft greift. Reparaturen einzelner Dokumente
gehören auf die Liste bekannter Lücken. Namen und Falschtreffer in unsauberem
Text sind Sache des Modells, nicht weiterer Regeln.

## Golden-58 (handverlesene harte Fälle)

| Konfiguration                | Recall     | Leak/Wert | Precision | Anmerkungen                                                                                                                                                                                                                |
| ---------------------------- | ---------- | --------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| cloud: mistral-small-3.2-24b | 98 %       | 2 %       | 81 %      | Laufende Referenz, s. Auto-Log unten.                                                                                                                                                                                      |
| lokal: qwen2.5:7b            | **96 %**   | **4 %**   | 79 %      | 2026-08-14, Pipeline-Header verifiziert `local:qwen2.5:7b`, 7:38 min. 237/246 Werte; 16 % der Nachrichten mit ≥1 Leak (Cloud: 9–10 %). Bestätigt den Corpus-Befund: ~2 Punkte hinter der Cloud auch auf den harten Fällen. |
| lokal: qwen2.5:3b            | _entfällt_ |           |           | Nach dem Corpus-Ergebnis (15 % Leak) als Full-Local-Kandidat ausgeschieden — Golden-Messung lohnt nicht.                                                                                                                   |

## Kandidaten geprüft und verworfen (Stand 2026-08-14)

- **Bonsai 27B (PrismML, 1-Bit/Ternary von Qwen3.6-27B):** in **allen**
  GGUF-Varianten mit Standard-Tooling unladbar. Ollama 0.31.1 und upstream
  llama.cpp b9850 scheitern identisch; die g64-Variante nutzt
  **ggml-Tensortyp 42**, upstream kennt nur 0–41 — der Ternary-Typ existiert
  nur in PrismMLs Fork. Watch-Kriterium für Neubewertung: Typ 42 landet in
  llama.cpp upstream (deren "Upstream Status"-Doku im Bonsai-demo-Repo).
  Third-Party-Ollama-Repacks (MobiusDevelopment) aus Supply-Chain-Gründen
  nicht für eine PII-Engine verwenden.
- **Nächster "großer lokaler" Kandidat, falls gewünscht:** Qwen3.6-27B als
  regulärer IQ2-Quant (~9,4 GB, lädt überall; laut PrismML schlechter als ihr
  Ternary, aber messbar statt theoretisch).

## Einordnung

Stand nach der Reihe: **Full Local ist mit der 7b-Stufe real.** 3b (85 %)
liegt zu nah am Floor; 7b erreicht mit 98 %/2 % fast die Cloud (99 %/1 %) —
auf einem 4,7-GB-Modell auf einem M1/16 GB. Das Muster über alle Stufen:
Regex/NER-Typen immer perfekt; die kontextabhängigen Typen skalieren mit der
Modellgröße — mit einer Ausnahme: **INSURANCE_ID leakt überall ~33–35 %**,
auch in der Cloud. Das ist ein Prompt-/Typdefinitions-Problem im Extraktor,
kein Kapazitätsproblem, und damit der lohnendste nächste Detection-Fix (hilft
allen Konfigurationen gleichzeitig). CREDENTIAL (17,6 % bei 7b vs 4,6 % Cloud)
bleibt der echte Restabstand. Der synthetische Corpus ist leichter als die
Golden-58; lokale Zahlen hier sind obere Schranken.

---

## Golden-58 Auto-Log

Each row is one `test_quality_suite` run. Newest entries are appended; prior results are never overwritten so setup changes can be compared.

| Date                 | Commit  | Pipeline                                                                              | Recall | Precision | FP  | Fallback | Grades                 |
| -------------------- | ------- | ------------------------------------------------------------------------------------- | ------ | --------- | --- | -------- | ---------------------- |
| 2026-06-06T17:56:02Z | c4dfb29 | NER(de_core_news_md, en_core_web_md) + cloud:google/gemma-3-12b-it                    | 98%    | 91%       | 14  | 16/58    | A=43 B=9 C=2 D=3 F=1   |
| 2026-06-12T18:24:58Z | c4dfb29 | NER(de_core_news_md, en_core_web_md) + cloud:google/gemma-3-12b-it                    | 98%    | 91%       | 14  | 16/58    | A=43 B=9 C=2 D=3 F=1   |
| 2026-06-12T18:34:09Z | c4dfb29 | NER(de_core_news_md, en_core_web_md) + cloud:google/gemma-3-12b-it                    | 97%    | 91%       | 14  | 18/58    | A=41 B=9 C=2 D=3 F=3   |
| 2026-06-12T19:29:31Z | c4dfb29 | NER(de_core_news_md, en_core_web_md) + cloud:google/gemma-3-12b-it                    | 98%    | 91%       | 14  | 16/58    | A=43 B=9 C=2 D=3 F=1   |
| 2026-06-14T13:26:39Z | d6c1a77 | NER(de_core_news_md, en_core_web_md) + cloud:google/gemma-3-12b-it                    | 98%    | 91%       | 14  | 16/58    | A=43 B=9 C=2 D=3 F=1   |
| 2026-06-14T13:28:01Z | d6c1a77 | NER(de_core_news_md, en_core_web_md) + cloud:google/gemma-3-12b-it                    | 98%    | 91%       | 14  | 16/58    | A=43 B=9 C=2 D=3 F=1   |
| 2026-06-14T13:48:12Z | bc91365 | NER(de_core_news_md, en_core_web_md) + cloud:google/gemma-3-12b-it                    | 98%    | 91%       | 14  | 16/58    | A=43 B=9 C=2 D=3 F=1   |
| 2026-06-14T14:40:49Z | bc91365 | NER(de_core_news_md, en_core_web_md) + cloud:google/gemma-3-12b-it                    | 98%    | 91%       | 14  | 16/58    | A=43 B=9 C=2 D=3 F=1   |
| 2026-06-14T14:46:55Z | bc91365 | NER(de_core_news_md, en_core_web_md) + cloud:google/gemma-3-12b-it                    | 98%    | 91%       | 14  | 16/58    | A=43 B=9 C=2 D=3 F=1   |
| 2026-06-14T22:08:56Z | baeaa32 | NER(de_core_news_md, en_core_web_md) + cloud:google/gemma-3-12b-it                    | 93%    | 91%       | 14  | 22/58    | A=39 B=7 C=3 D=4 F=5   |
| 2026-06-20T18:41:02Z | f81b878 | NER(de_core_news_md, en_core_web_md) + cloud:google/gemma-3-12b-it                    | 98%    | 91%       | 14  | 16/58    | A=43 B=9 C=2 D=3 F=1   |
| 2026-06-20T18:58:56Z | 6220aa4 | NER(de_core_news_md, en_core_web_md) + cloud:google/gemma-3-12b-it                    | 98%    | 91%       | 14  | 16/58    | A=43 B=9 C=2 D=3 F=1   |
| 2026-06-20T19:26:18Z | ba35b01 | NER(de_core_news_md, en_core_web_md) + cloud:google/gemma-3-12b-it                    | 98%    | 91%       | 14  | 16/58    | A=43 B=9 C=2 D=3 F=1   |
| 2026-07-21T11:28:29Z | ae5dc89 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-21T12:02:54Z | c3944db | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-21T15:16:18Z | 07c0d1c | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=32 B=10 C=4 D=11 F=1 |
| 2026-07-21T16:10:53Z | dd65ed1 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=32 B=10 C=4 D=11 F=1 |
| 2026-07-21T18:23:05Z | 097e038 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-07-22T17:09:50Z | ec2e9b2 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-07-22T19:03:46Z | f11a37f | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=35 B=10 C=2 D=10 F=1 |
| 2026-07-22T20:01:31Z | 2ec329c | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-23T06:41:27Z | 9510cfb | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=33 B=10 C=4 D=10 F=1 |
| 2026-07-23T07:09:50Z | 9510cfb | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-23T12:04:47Z | 9510cfb | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-23T17:34:08Z | c37e04a | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 76%       | 37  | 0/58     | A=31 B=12 C=2 D=12 F=1 |
| 2026-07-23T17:59:36Z | 124e549 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=31 B=12 C=4 D=10 F=1 |
| 2026-07-23T18:21:36Z | 257e401 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-07-23T18:45:01Z | 1b0a0f3 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 0/58     | A=33 B=11 C=3 D=10 F=1 |
| 2026-07-23T19:14:40Z | 569eb90 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-23T20:10:00Z | d4141f8 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=34 B=10 C=2 D=11 F=1 |
| 2026-07-24T07:24:37Z | 10f83e8 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 0/58     | A=33 B=11 C=2 D=11 F=1 |
| 2026-07-24T07:32:33Z | 8e53e2b | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 0/58     | A=33 B=11 C=3 D=10 F=1 |
| 2026-07-24T09:48:08Z | 8928338 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 0/58     | A=33 B=11 C=3 D=10 F=1 |
| 2026-07-24T10:30:12Z | f717235 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-24T11:13:31Z | ef8153f | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 78%       | 34  | 0/58     | A=32 B=11 C=3 D=11 F=1 |
| 2026-07-24T15:04:09Z | 9cd542f | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 1/58     | A=33 B=11 C=2 D=11 F=1 |
| 2026-07-24T16:55:45Z | a7b4bf3 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-24T18:29:01Z | 0059b9b | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 1/58     | A=33 B=11 C=3 D=10 F=1 |
| 2026-07-24T20:40:26Z | 92e362a | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 81%       | 29  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-24T21:07:54Z | 92e362a | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 1/58     | A=34 B=10 C=2 D=11 F=1 |
| 2026-07-24T22:07:53Z | 0bf1e18 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-07-24T22:39:35Z | d8f85e3 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=32 B=12 C=3 D=10 F=1 |
| 2026-07-25T06:17:04Z | 2f86d52 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 1/58     | A=33 B=11 C=3 D=10 F=1 |
| 2026-07-25T06:45:21Z | d6901d8 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 0/58     | A=34 B=9 C=3 D=11 F=1  |
| 2026-07-25T07:29:33Z | 0a10fef | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-25T07:54:07Z | 0a10fef | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-07-25T08:53:49Z | 3f4b0a8 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-25T18:38:24Z | 939c498 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-27T11:37:50Z | bb65657 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-07-27T19:31:31Z | b06a483 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-28T12:33:43Z | b06a483 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=32 B=12 C=2 D=11 F=1 |
| 2026-07-28T12:39:58Z | 3baeada | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-07-28T20:33:36Z | dd1f2cc | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-28T20:36:09Z | dd1f2cc | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 1/58     | A=33 B=11 C=3 D=10 F=1 |
| 2026-07-28T20:45:41Z | 1c604a1 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-29T06:42:32Z | f52b6c4 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 1/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-07-29T11:24:50Z | beb5f7b | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 77%       | 36  | 0/58     | A=30 B=11 C=4 D=12 F=1 |
| 2026-07-29T21:03:13Z | 3632d92 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=33 B=10 C=4 D=10 F=1 |
| 2026-07-29T21:24:19Z | 2e0af63 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-07-30T06:34:12Z | 9a2f0b4 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 1/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-07-31T18:55:07Z | d76dae2 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 77%       | 35  | 0/58     | A=33 B=10 C=2 D=12 F=1 |
| 2026-07-31T19:26:15Z | 70089f3 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 78%       | 34  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-08-01T09:18:21Z | 0e60c44 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 78%       | 34  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-08-01T09:22:55Z | ec3572d | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-08-01T09:44:12Z | 26b9b3c | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-08-01T10:33:30Z | 510c004 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 0/58     | A=33 B=11 C=3 D=10 F=1 |
| 2026-08-01T13:42:24Z | 561c80a | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 77%       | 35  | 0/58     | A=32 B=10 C=3 D=12 F=1 |
| 2026-08-01T13:50:50Z | c86b00f | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-08-01T14:11:24Z | c86b00f | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-08-01T14:18:49Z | 335bb1a | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-08-01T17:15:47Z | 7d061a3 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=33 B=10 C=4 D=10 F=1 |
| 2026-08-01T17:43:42Z | 88b0b5b | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 78%       | 34  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-08-01T18:11:51Z | 9e8c265 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 77%       | 35  | 0/58     | A=32 B=10 C=3 D=12 F=1 |
| 2026-08-01T18:53:43Z | 78b18a5 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-08-01T19:47:47Z | 8c7b585 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 78%       | 34  | 0/58     | A=32 B=11 C=3 D=11 F=1 |
| 2026-08-01T20:12:11Z | 3f544e0 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-08-02T16:28:01Z | 1d0018f | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-08-02T17:27:10Z | 8f2d06d | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-08-02T19:48:04Z | 0dab9d9 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-08-02T21:29:12Z | bc792b8 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-08-03T12:16:05Z | 727709e | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 97%    | 79%       | 33  | 6/58     | A=31 B=10 C=4 D=10 F=3 |
| 2026-08-03T13:03:54Z | bb6f9f6 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 96%    | 79%       | 33  | 5/58     | A=32 B=11 C=2 D=9 F=4  |
| 2026-08-03T15:41:54Z | 3bfc9bb | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=32 B=10 C=4 D=11 F=1 |
| 2026-08-03T16:09:06Z | 3bfc9bb | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 96%    | 80%       | 31  | 5/58     | A=32 B=9 C=5 D=9 F=3   |
| 2026-08-04T07:40:32Z | 9a305f9 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=10 C=3 D=10 F=1 |
| 2026-08-04T07:55:21Z | 4a1a890 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-08-04T08:27:08Z | 564a1eb | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 97%    | 80%       | 31  | 1/58     | A=34 B=10 C=3 D=9 F=2  |
| 2026-08-04T09:08:18Z | 564a1eb | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 96%    | 81%       | 30  | 4/58     | A=33 B=9 C=4 D=10 F=2  |
| 2026-08-04T12:18:13Z | 7c9e49d | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 95%    | 80%       | 31  | 10/58    | A=29 B=9 C=7 D=10 F=3  |
| 2026-08-04T19:26:38Z | a1f109e | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 95%    | 80%       | 31  | 5/58     | A=32 B=10 C=3 D=11 F=2 |
| 2026-08-05T06:38:52Z | 69f0533 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-08-05T07:39:43Z | 89e9d3c | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 79%    | 80%       | 31  | 35/58    | A=16 B=6 C=9 D=9 F=18  |
| 2026-08-05T07:46:42Z | 7e4d7d6 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 85%    | 84%       | 25  | 31/58    | A=23 B=11 C=5 D=6 F=13 |
| 2026-08-05T08:12:40Z | 7e4d7d6 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-08-05T08:44:05Z | fdea2b2 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 90%    | 81%       | 30  | 17/58    | A=25 B=10 C=4 D=8 F=11 |
| 2026-08-08T18:25:24Z | db7419f | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=10 C=3 D=11 F=1 |
| 2026-08-08T19:47:36Z | c4f9dce | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 95%    | 81%       | 29  | 4/58     | A=32 B=9 C=4 D=9 F=4   |
| 2026-08-08T20:23:57Z | c4f9dce | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=33 B=11 C=3 D=10 F=1 |
| 2026-08-08T20:33:08Z | c4f9dce | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 78%       | 34  | 0/58     | A=33 B=11 C=2 D=11 F=1 |
| 2026-08-08T20:52:26Z | c4f9dce | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 81%       | 30  | 0/58     | A=33 B=11 C=4 D=9 F=1  |
| 2026-08-08T20:58:37Z | c4f9dce | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 0/58     | A=33 B=11 C=3 D=10 F=1 |
| 2026-08-09T19:14:54Z | 991449b | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 81%       | 30  | 0/58     | A=34 B=11 C=3 D=9 F=1  |
| 2026-08-11T07:05:19Z | edc8a70 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 0/58     | A=33 B=11 C=3 D=10 F=1 |
| 2026-08-11T07:32:22Z | fbc0b50 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 95%    | 81%       | 30  | 3/58     | A=30 B=11 C=5 D=9 F=3  |
| 2026-08-12T08:11:58Z | 9effe94 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 0/58     | A=33 B=11 C=3 D=10 F=1 |
| 2026-08-12T08:38:24Z | e98efaa | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 33  | 0/58     | A=31 B=12 C=3 D=11 F=1 |
| 2026-08-12T19:04:45Z | e98efaa | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 0/58     | A=34 B=11 C=2 D=10 F=1 |
| 2026-08-13T20:04:35Z | 09b9f6a | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 95%    | 81%       | 30  | 5/58     | A=32 B=11 C=3 D=9 F=3  |
| 2026-08-13T21:47:41Z | 09b9f6a | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 93%    | 81%       | 29  | 5/58     | A=34 B=8 C=3 D=10 F=3  |
| 2026-08-14T09:42:50Z | 5eb303a | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 0/58     | A=33 B=11 C=3 D=10 F=1 |
| 2026-08-14T09:50:53Z | 5eb303a | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=11 C=3 D=9 F=1  |
| 2026-08-14T10:18:57Z | 9c84b8a | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 81%       | 30  | 0/58     | A=33 B=11 C=4 D=9 F=1  |
| 2026-08-14T14:38:05Z | 57dbe98 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 79%       | 32  | 0/58     | A=33 B=11 C=3 D=10 F=1 |
| 2026-08-14T18:19:40Z | dd5db38 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 81%       | 30  | 0/58     | A=34 B=11 C=3 D=9 F=1  |
| 2026-08-14T19:04:12Z | 2b47210 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 80%       | 31  | 0/58     | A=34 B=11 C=3 D=9 F=1  |
| 2026-08-14T20:09:39Z | edd02dd | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 71%    | 86%       | 21  | 58/58    | A=13 B=5 C=11 D=5 F=24 |
| 2026-08-14T21:42:59Z | 39548dc | NER(de_core_news_md, en_core_web_md) + local:qwen2.5:7b                               | 96%    | 79%       | 33  | 0/58     | A=32 B=9 C=4 D=11 F=2  |
| 2026-08-15T05:54:12Z | 0e5f704 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98%    | 82%       | 28  | 0/58     | A=34 B=11 C=3 D=9 F=1  |
| 2026-08-15T06:14:48Z | e160894 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98% | 82% | 28 | 0/58 | A=34 B=11 C=3 D=9 F=1 |
| 2026-08-15T08:50:38Z | 11dfab0 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98% | 82% | 28 | 0/58 | A=34 B=11 C=3 D=9 F=1 |
| 2026-08-15T17:59:53Z | 6fd72b2 | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98% | 82% | 28 | 0/58 | A=34 B=11 C=3 D=9 F=1 |
| 2026-08-15T18:46:47Z | 13d273c | NER(de_core_news_md, en_core_web_md) + cloud:mistralai/mistral-small-3.2-24b-instruct | 98% | 82% | 28 | 0/58 | A=34 B=11 C=3 D=9 F=1 |
