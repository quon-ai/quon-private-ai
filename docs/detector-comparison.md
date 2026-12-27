# QUON and nine other PII detectors on three public test sets

The ten systems were built to hide different things, so each table shows what
a system hides, what it redacts wrongly, and F1 as the balance of the two.

## In short

- On F1 QUON is first on all three sets: 0.950 on German e-mails (DFKI's
  product with default settings follows with 0.919), 0.899 on German clinical
  letters (DFKI's model alone, 0.822) and 0.767 on English court judgments by
  the benchmark's own script (Presidio, 0.754).
- On what is found alone it is not first. NVIDIA's model hides 503 of the 517
  items in the e-mails and QUON 488, with 324 wrong redactions against 22.
- QUON leaves bare student numbers, court case numbers and initials readable.

## The three sets

**CodE Alltag S** (Krieg-Holz et al., 2016; Eder et al., 2020; CC BY-SA 4.0):
800 German e-mails donated by volunteers, with names, addresses and numbers
replaced by realistic surrogates. It ships no labels, so we labelled 200
e-mails drawn at random (126,614 characters) by the rules below.

**GraSCCo PII v2** (GeMTeX, DOI 10.5281/zenodo.15747389, CC BY 4.0): 63
synthetic German discharge letters and findings, 248,686 characters, 1,436
annotations in 20 labels.

**TAB**, the Text Anonymization Benchmark (Pilán et al., 2022, MIT): the 127
judgments of the European Court of Human Rights in its test split, in English,
647,638 characters, with every mention marked that could help to identify the
applicant.

## The systems

Each ran on the CPU of the same laptop, offline, on the plain text of a document.

| System | Version and settings |
|---|---|
| QUON | December 2026 development version (after release 1.0.0), `GLINER_ENABLED=1`, otherwise default settings |
| DFKI Privacy Guardrail, product with default settings | `dfki-dsa/pii-guardrail-browser-extension` at `ee9838e`, 4-bit model, as a fresh install has it, run in Node |
| DFKI model alone | the same model through their code, without pattern layer and group filter |
| OpenAI Privacy Filter | `openai/privacy-filter` at `7ffa9a04`, decoding as in OpenAI's tool |
| LLM Guard | 0.3.16, `Anonymize` scanner, default entity types (English), its own chunking on |
| Presidio | presidio-analyzer 2.2.366, `AnalyzerEngine()` unchanged, English |
| Knowledgator | `knowledgator/gliner-pii-large-v1.0` at `5fde1420`, the 40 labels of its card |
| NVIDIA | `nvidia/gliner-PII` at `bd23e8ef`, settings of NVIDIA's reference server |
| GLiNER multi PII alone | `urchade/gliner_multi_pii-v1` at `1fcf13e8`: the model inside QUON, without QUON's rules |
| bert-base-NER | `dslim/bert-base-NER` at `d1a3e8f1`, a general English entity model, not a PII tool |
| Piiranha v1 | `iiiorg/piiranha-v1-detect-personal-information` at `255acde6` |

LLM Guard's default model and Piiranha are non-commercial, NVIDIA's model has
its own licence.

## How a run was scored

Every span a system returns counts as a redaction, whatever its type.

**What has to be hidden** is a person's name, birth date, address, phone
number and e-mail address, and numbers that point to a person: 517 items in
the e-mails (431 of them names), 498 of GraSCCo's annotations, and on TAB the
1,136 person mentions and 134 birth dates. A name is hidden when every word of
it is covered. A title in front and an initial inside a longer name may stay.

**What may be hidden** counts neither for nor against a system: organisations,
a company's address and phone number, places, other dates, amounts, links and,
on the German sets, what a system types as health or origin. This sorting is
ours. **Wrong redactions** are redactions on any other text.

**F1** is the harmonic mean of recall (items hidden of those that have to be)
and precision (items hidden of items hidden plus wrong redactions). For TAB,
whose annotators also marked states, courts and every date, the table gives
the metrics of its own `evaluation.py`, unchanged, with uniform weights: token
recall, precision and F1, and the share of direct and quasi-identifiers of
which every mention is masked (ER). TAB's person label covers the initials a
court puts in place of a name ("K", "Mrs G."), so the table splits its 1,136
mentions into 1,033 with a word of three or more letters besides a title and
103 without.

## CodE Alltag: 200 e-mails in German

| System | Must-hide items hidden (of 517) | Names (of 431) | Numbers of a person (of 15) | Wrong redactions | Share of text hidden | F1 |
|---|---|---|---|---|---|---|
| QUON | 488 (94.4%) | 419 | 4 | 22 | 6.4% | 0.950 |
| DFKI product (default settings) | 474 (91.7%) | 417 | 3 | 41 | 9.3% | 0.919 |
| DFKI model alone | 482 (93.2%) | 417 | 5 | 69 | 10.9% | 0.903 |
| LLM Guard (English default) | 425 (82.2%) | 372 | 0 | 120 | 6.4% | 0.800 |
| OpenAI Privacy Filter | 351 (67.9%) | 272 | 12 | 36 | 6.9% | 0.777 |
| NVIDIA | 503 (97.3%) | 419 | 14 | 324 | 14.9% | 0.749 |
| Knowledgator | 424 (82.0%) | 352 | 12 | 234 | 11.7% | 0.722 |
| Piiranha v1 | 207 (40.0%) | 152 | 3 | 17 | 4.9% | 0.559 |
| GLiNER multi PII alone | 463 (89.6%) | 407 | 2 | 889 | 14.1% | 0.495 |
| Presidio (English default) | 365 (70.6%) | 333 | 14 | 1,829 | 33.0% | 0.269 |
| bert-base-NER (English) | 140 (27.1%) | 130 | 0 | 1,577 | 12.3% | 0.125 |

- **NVIDIA's model finds the most.** It hides as many names as QUON and 14 of
  the 15 student, customer and order numbers, where QUON hides 4.
- **DFKI's product with default settings** leaves 17 of the 35 phone numbers
  readable, and 24 of its 41 wrong redactions are words it takes for
  organisations.
- **QUON** leaves 5 first names in lower case readable, and 8 of its 22 wrong
  redactions are "Polv.", short for a degree course. Drawing 200 of the 200
  e-mails with replacement 5,000 times, its F1 stays above that of DFKI's
  product in 99.5% of the draws.

## GraSCCo: 63 clinical letters in German

| System | Must-hide items hidden (of 498) | Wrong redactions | Share of text hidden | F1 | Corpus's own reading (of 1,297) |
|---|---|---|---|---|---|
| QUON | 462 (92.8%) | 68 | 4.5% | 0.899 | 930 (71.7%) |
| DFKI model alone | 439 (88.2%) | 131 | 5.3% | 0.822 | 560 (43.2%) |
| DFKI product (default settings) | 371 (74.5%) | 74 | 3.6% | 0.787 | 480 (37.0%) |
| OpenAI Privacy Filter | 312 (62.7%) | 79 | 4.3% | 0.702 | 769 (59.3%) |
| Piiranha v1 | 258 (51.8%) | 125 | 2.3% | 0.586 | 342 (26.4%) |
| GLiNER multi PII alone | 436 (87.6%) | 699 | 24.4% | 0.534 | 684 (52.7%) |
| NVIDIA | 460 (92.4%) | 830 | 9.6% | 0.515 | 1,162 (89.6%) |
| Knowledgator | 435 (87.3%) | 1,299 | 27.7% | 0.390 | 588 (45.3%) |
| LLM Guard (English default) | 237 (47.6%) | 849 | 3.7% | 0.299 | 274 (21.1%) |
| Presidio (English default) | 378 (75.9%) | 3,896 | 31.3% | 0.158 | 1,016 (78.3%) |
| bert-base-NER (English) | 105 (21.1%) | 5,308 | 11.3% | 0.036 | 152 (11.7%) |

- **QUON and NVIDIA's model** find about the same, 462 and 460. NVIDIA's model
  leads in the corpus's own reading, which counts every label except titles,
  632 of them dates.
- **QUON** leaves 9 of 29 patient numbers readable ("PIZ:", "Fallzahl:") and
  the surnames "Knoblauch", "Hals" and "Weil". 29 of its 68 wrong redactions
  are "Kollegin" or "Kollege" in a salutation.
- **DFKI's product with default settings** leaves all 61 birth dates and all
  29 patient numbers readable, because their types are off by default.

## TAB: 127 court judgments in English

| System | Names written out (of 1,033) | Initials (of 103) | Birth dates (of 134) | Organi&shy;sations | Unmarked text | Token recall | Token precision | Token F1 | ER direct | ER quasi |
|---|---|---|---|---|---|---|---|---|---|---|
| QUON | 1,002 (97.0%) | 57 | 130 | 35 | 9 | 0.657 | 0.921 | 0.767 | 0.478 | 0.612 |
| Presidio | 937 (90.7%) | 56 | 130 | 78 | 180 | 0.756 | 0.752 | 0.754 | 0.486 | 0.764 |
| NVIDIA | 1,017 (98.5%) | 58 | 130 | 458 | 1,399 | 0.783 | 0.610 | 0.686 | 0.514 | 0.748 |
| OpenAI Privacy Filter | 711 (68.8%) | 69 | 105 | 16 | 2 | 0.332 | 0.910 | 0.487 | 0.373 | 0.274 |
| DFKI model alone | 1,013 (98.1%) | 80 | 129 | 1,552 | 336 | 0.432 | 0.462 | 0.447 | 0.588 | 0.351 |
| Knowledgator | 868 (84.0%) | 57 | 123 | 515 | 638 | 0.337 | 0.552 | 0.418 | 0.469 | 0.264 |
| DFKI product (default settings) | 995 (96.3%) | 80 | 0 | 1,489 | 100 | 0.365 | 0.472 | 0.412 | 0.490 | 0.257 |
| GLiNER multi PII alone | 995 (96.3%) | 96 | 130 | 1,829 | 3,679 | 0.439 | 0.327 | 0.375 | 0.500 | 0.350 |
| Piiranha v1 | 529 (51.2%) | 19 | 111 | 31 | 14 | 0.205 | 0.863 | 0.331 | 0.321 | 0.096 |
| bert-base-NER | 782 (75.7%) | 48 | 0 | 2,109 | 2,189 | 0.343 | 0.291 | 0.315 | 0.433 | 0.217 |
| LLM Guard | 578 (56.0%) | 2 | 0 | 127 | 193 | 0.190 | 0.859 | 0.312 | 0.393 | 0.070 |

- **Names.** NVIDIA's model and DFKI's model alone hide more written-out names
  than QUON. Of the 31 QUON leaves readable, 14 are roles or relations ("his
  wife", "Captain"). It does not redact a value of one or two characters,
  which leaves 46 of the 103 initials readable. Rows with 0 birth dates have
  no date type switched on.
- **Organisations** are not counted as an error. QUON keeps them on purpose,
  DFKI's product hides them by default, TAB marks 60% of them as "can stay".
- **Token F1.** The lead over Presidio is narrow. NVIDIA and Presidio lead on
  token recall because they also hide places and all dates, and no system
  hides the case numbers well (QUON none of 358). Counting only names and
  birth dates against redactions on unmarked text, F1 is 0.964 for QUON, 0.879
  for DFKI's product and 0.873 for Presidio.

## What each kind of system gets wrong

Examples from the e-mails. Brackets mark what stayed readable or what was
redacted by mistake.

- **Rules and models with checks behind them (QUON, DFKI's product).** Both
  hide about 97% of the names with few wrong redactions, 22 and 41. QUON
  misses "Mit freundlichen Grüßen, Nancy Kerscher ([1281337])", a student
  number without its label, and "lieber [mark], in anlehnung an eine deiner
  geschichten". DFKI's product misses phone numbers such as "[9203 - 48 23 98
  63]", and by default it hides what it takes for an organisation,
  "[Turkologie]", "[MfG]".
- **Models trained on PII labels (OpenAI Privacy Filter, Piiranha, LLM Guard's
  default model).** Good at values with a fixed form: OpenAI's filter hides
  all 21 e-mail addresses and 34 of the 35 phone numbers with 36 wrong
  redactions. German first names are the gap. It leaves 159 of the 431 names
  readable ("[Cédric]" six times) and takes sign-offs for names ("[LG]",
  "[Lieben Gruß]"). LLM Guard's English model cuts German words apart
  ("[lie]", "[rü]") and hides no address or student number.
- **Models that take a label list at run time (NVIDIA, Knowledgator, GLiNER
  multi PII).** They find the most, and they redact what a label resembles.
  NVIDIA's list has occupation and education level, and 201 of its 324 wrong
  redactions are words like "[Bachelor]" and "[Busfahrer]". GLiNER multi PII
  alone takes "[ich]" for a person 433 times. Knowledgator redacts the word
  for a value ("[Handynummer]").
- **English defaults on German text (Presidio, bert-base-NER).** Presidio's
  English model reads capitalised German words as places and names ("[Sehr]"
  63 times), and its patterns miss 28 of the 35 phone numbers. bert-base-NER
  has no patterns and returns pieces of words ("[Lie]", "[Hall]").
