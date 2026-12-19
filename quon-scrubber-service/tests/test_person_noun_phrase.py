"""PERSON claims that are a pronoun, a noun phrase or QUON's own placeholder.

The zero-shot detector calls role nouns and pronouns people, and the
replacement then paints every occurrence of the value. These tests feed the
pipeline the claims that detector makes on such text, so they hold whether or
not the model is installed and whatever it scores on a given day. Every name
and every document here is invented.
"""

import asyncio

import pytest

import ner
from models import ScrubOptions
from scrubber import _drop_noun_phrase_persons, detect_language, pseudonymize, scrub


@pytest.fixture(scope="module", autouse=True)
def _warm_ner():
    ner.warmup()


def _require_ner():
    if not ner.is_ready():
        pytest.skip("spaCy NER models not installed")


def _persons(monkeypatch, text, claims, language="auto"):
    """PERSON values the pipeline redacts when the detectors claim ``claims``.

    Both detectors are replaced: spaCy claims nothing, the zero-shot model
    claims exactly ``claims``, and the cross-check passes all of them, which is
    what it does with a role noun in subject position.
    """
    _require_ner()
    import gliner_detect
    from config import settings

    monkeypatch.setattr(settings, "gliner_enabled", True)
    monkeypatch.setattr(ner, "detect_ner", lambda *_a, **_k: [])
    monkeypatch.setattr(
        gliner_detect,
        "detect_gliner_with_spans",
        lambda _t: ([{"type": "PERSON", "value": v, "score": 0.9} for v in claims], []),
    )
    monkeypatch.setattr(gliner_detect, "person_crosscheck_keep", lambda *_a, **_k: True)
    result = asyncio.run(scrub(text, ScrubOptions(language=language)))
    return {e.value for e in result.entities if e.type == "PERSON"}, result


# An English judgment with one umlaut, in the name of a judge.
JUDGMENT = (
    "The case originated in an application against the Republic of Poland lodged "
    "with the Court by a Polish national, Mr Tomasz Wolniak (the applicant), who "
    "was represented by Ms Jadwiga Brühl, a lawyer practising in Gdynia. "
    "The applicant complained that he had been detained without a hearing. "
    "He submitted that the public prosecutor had not answered his request, and "
    "that the investigating judge had refused to hear him. She had not given "
    "reasons. The Registrar informed the parties that the Acting President had "
    "decided to give notice of the application to the Government. We note that "
    "the applicant did not appeal, and that he was released on the same day. "
    "Counsel replied: Your Honour, they have not disclosed the file to us. "
    "The Wolniak case was then joined to two others, and the Court heard Wolniak "
    "in person. It finds that there has been a violation, and that the "
    "respondent State is to pay the applicant the amount he has claimed."
)


def test_english_prose_with_one_german_name_is_read_as_english():
    """One umlaut must not send an English document to the German tagger.

    The German tagger calls "he" and "the applicant" proper nouns, and every
    grammar guard on PERSON then keeps them.
    """
    assert detect_language(JUDGMENT) == "en"
    # Short English with a German name keeps the German model, which knows the
    # name; a German text that quotes English stays German.
    assert detect_language("Please send it to Jürgen Müller today") == "de"
    # English with a German sentence in it: the English model would miss the
    # surname that stands alone there.
    english = (
        "Please note that the meeting will be held on Monday and that all of the "
        "people who have been invited should bring their own notes with them, "
        "because we will go through the plan of the team and the things that "
        "have to be done before the end of the month. "
    )
    assert detect_language(english + "Mr Brühl will be there too.") == "en"
    assert (
        detect_language(english + "Der Schröder und Özlem Kaya kommen auch, ruft den Kaya an.")
        == "de"
    )
    assert (
        detect_language(
            "Ich habe ihm geschrieben: we need to talk about the contract and "
            "the invoice. Er möchte das nicht, weil die Rechnung schon bezahlt "
            "ist und der Vertrag für uns noch gilt."
        )
        == "de"
    )


def test_pronouns_and_roles_in_a_judgment_are_not_people(monkeypatch):
    claims = [
        "Tomasz Wolniak", "Wolniak", "Jadwiga Brühl",
        "he", "She", "We", "they",
        "the applicant", "applicant", "public prosecutor", "investigating judge",
        "Registrar", "Acting President", "Your Honour",
    ]  # fmt: skip
    persons, result = _persons(monkeypatch, JUDGMENT, claims)

    assert {"Tomasz Wolniak", "Wolniak", "Jadwiga Brühl"} <= persons
    assert persons == {"Tomasz Wolniak", "Wolniak", "Jadwiga Brühl"}, persons
    # The words stay readable, which is the point: a judgment with every "he"
    # and "the applicant" replaced tells the model nothing.
    assert "The applicant complained that he had been detained" in result.scrubbed


def test_a_surname_keeps_its_redaction_next_to_an_article(monkeypatch):
    """"The Wolniak case" is an article in front of a name, not of a noun.

    The article belongs to "case". And a name that is a common word too stays
    redacted when the text addresses someone by it.
    """
    persons, _ = _persons(monkeypatch, JUDGMENT, ["Wolniak"])
    assert "Wolniak" in persons

    text = (
        "Mr Baker lodged the appeal in March. The Baker appeal was dismissed, "
        "and the baker next door was not a party to it."
    )
    persons, _ = _persons(monkeypatch, text, ["Baker"])
    assert "Baker" in persons

    text = "Sehr geehrter Herr Fischer, der Fischer vom Hafen liefert erst am Freitag."
    persons, _ = _persons(monkeypatch, text, ["Fischer"])
    assert "Fischer" in persons


def test_a_name_label_keeps_a_surname_next_to_an_article(monkeypatch):
    text = "Name: Koch, Vorname: Anna\nDer Koch hat gestern noch einmal angerufen."
    persons, _ = _persons(monkeypatch, text, ["Koch"], "de")
    assert "Koch" in persons


def test_english_family_names_and_names_behind_a_possessive_stay(monkeypatch):
    """English names a family with an article and a plural: "the Smiths"."""
    text = "The Smiths came over for dinner. Send the photos to my Grace, please."
    persons, _ = _persons(monkeypatch, text, ["Smiths", "Grace"], "en")
    assert persons == {"Smiths", "Grace"}


def test_an_acronym_joined_to_a_surname_stays_redacted(monkeypatch):
    """Only a compound that ends in a common noun is a staff category."""
    text = "Der JP-Schmidt kam zu spät, mit der Familie MA-Koch und dem DJ-Meier."
    persons, _ = _persons(monkeypatch, text, ["JP-Schmidt", "MA-Koch", "DJ-Meier"], "de")
    assert persons == {"JP-Schmidt", "MA-Koch", "DJ-Meier"}


def test_a_title_keeps_a_surname_that_is_a_pronoun(monkeypatch):
    text = "Dr. He and Ms You joined the call at nine. The slides are attached."
    persons, _ = _persons(monkeypatch, text, ["He", "You"])
    assert persons == {"He", "You"}


def test_english_pronouns_in_german_text_are_not_people(monkeypatch):
    """The German tagger does not know "I", "we" and "You" and calls them names."""
    text = (
        "Kannst du mir das für die Runde übersetzen? I think we should move the "
        "review. You are right, schrieb Katrin Seidel gestern, we can do that."
    )
    persons, _ = _persons(monkeypatch, text, ["I", "we", "You", "Katrin Seidel"])
    assert persons == {"Katrin Seidel"}


def test_staff_category_compound_is_not_a_person(monkeypatch):
    """An acronym joined to a noun is unknown to the vocabulary, as a rare name is.

    Being unknown must not vouch for it: the hyphen is the only reason.
    """
    text = (
        "Der KB-Sachbearbeiter prüft den Antrag binnen zwei Wochen. Die Zulage "
        "des KB-Sachbearbeiters wird jährlich angepasst. Für KB-Angestellte gilt "
        "die Regelung ebenso, der Anspruch eines KB-Angestellten bleibt bestehen. "
        "Rückfragen beantwortet Carola Wiesner, in ihrer Abwesenheit "
        "Paul-Heinz Rörricht."
    )
    claims = [
        "KB-Sachbearbeiter", "KB-Sachbearbeiters", "KB-Angestellten",
        "Carola Wiesner", "Paul-Heinz Rörricht",
    ]  # fmt: skip
    persons, result = _persons(monkeypatch, text, claims)
    assert persons == {"Carola Wiesner", "Paul-Heinz Rörricht"}, persons
    assert "Der KB-Sachbearbeiter prüft" in result.scrubbed


def test_one_article_is_enough_for_a_role_noun(monkeypatch):
    """A role noun mostly stands without its article: in form labels and lists.

    A vote over its occurrences keeps it then. One occurrence behind its own
    article shows what the word is, as long as nothing says it is a name.
    """
    text = (
        "Name Antragsteller, Anschrift Antragsteller, Telefon Antragsteller, "
        "E-Mail Antragsteller. Die Unterlagen reicht der Antragsteller bis zum "
        "Monatsende ein. Bearbeitung: Henrike Lohmann"
    )
    persons, _ = _persons(monkeypatch, text, ["Antragsteller", "Henrike Lohmann"], "de")
    assert persons == {"Henrike Lohmann"}


def test_a_first_name_behind_an_article_stays_redacted(monkeypatch):
    """Spoken German puts an article in front of a first name: "der Max"."""
    text = (
        "Gestern war der Max bei uns, und die Julia kam später dazu. "
        "Die Lehrerin hat dann lange mit dem Max gesprochen."
    )
    persons, _ = _persons(monkeypatch, text, ["Max", "Julia", "Lehrerin"], "de")
    assert persons == {"Max", "Julia"}

    # A surname the tagger does not know, behind an article.
    text = "Ich habe mit dem Rörricht telefoniert, die Yildirimoglu hat abgesagt."
    persons, _ = _persons(monkeypatch, text, ["Rörricht", "Yildirimoglu"], "de")
    assert persons == {"Rörricht", "Yildirimoglu"}


def test_the_gate_leaves_lowercase_text_alone():
    """Chat text without capitals gives the tagger nothing to read a name from."""
    _require_ner()
    text = "gestern war der jonas bei uns und hat lange mit der lena gespielt"
    dets = [{"type": "PERSON", "value": v} for v in ("jonas", "lena")]
    assert _drop_noun_phrase_persons(text, dets, ner.pos_doc(text, "de")) == dets


def test_a_longer_name_vouches_only_while_it_stays():
    """ "Thomas Fischer" keeps "der Fischer"; a dropped phrase keeps nothing."""
    _require_ner()
    text = "Thomas Fischer hat angerufen. Morgen kommt der Fischer noch einmal vorbei."
    dets = [{"type": "PERSON", "value": v} for v in ("Fischer", "Thomas Fischer")]
    kept = _drop_noun_phrase_persons(text, dets, ner.pos_doc(text, "de"))
    assert [d["value"] for d in kept] == ["Fischer", "Thomas Fischer"]

    text = (
        "The Acting President signed the order. The President had been away, "
        "and the order was sent to the parties on the same day."
    )
    dets = [{"type": "PERSON", "value": v} for v in ("President", "Acting President")]
    dets.append({"type": "EMAIL", "value": "office@example.org"})
    kept = _drop_noun_phrase_persons(text, dets, ner.pos_doc(text, "en"))
    assert kept == [{"type": "EMAIL", "value": "office@example.org"}]


def test_the_gate_keeps_every_claim_it_cannot_parse():
    """No parse is no evidence. Only the pronoun rule needs none."""
    text = "The Registrar wrote to him. He did not answer."
    dets = [{"type": "PERSON", "value": v} for v in ("Registrar", "He")]
    kept = _drop_noun_phrase_persons(text, dets, None)
    assert [d["value"] for d in kept] == ["Registrar"]

    class Broken:
        lang_ = "en"

        def char_span(self, *_a, **_k):
            raise RuntimeError("no parse")

    kept = _drop_noun_phrase_persons(text, dets[:1], Broken())
    assert [d["value"] for d in kept] == ["Registrar"]


def test_the_gate_can_be_switched_off(monkeypatch):
    from config import settings

    monkeypatch.setattr(settings, "person_noun_phrase_guard", False)
    text = "Kannst du das übersetzen? I think we should move the review."
    persons, _ = _persons(monkeypatch, text, ["I"])
    assert persons == {"I"}


@pytest.mark.parametrize("style", ["typed", "generic", "indexed"])
@pytest.mark.parametrize("claim", ["[PERSON]", "PERSON", "Person", "[PERSON_2]", "DATUM"])
def test_a_placeholder_is_never_redacted_again(style, claim):
    """Text that went through QUON once comes back in the next prompt.

    Replacing inside a placeholder leaves "[[PERSON]]", which the client cannot
    map back to anything.
    """
    text = "[PERSON] hat [PERSON_2] am [DATUM] geschrieben, dass [PERSON] nicht kommt."
    options = ScrubOptions(placeholder_style=style)
    scrubbed, entities = pseudonymize(text, [{"type": "PERSON", "value": claim}], options)
    assert scrubbed == text
    assert entities == []


def test_a_word_is_still_redacted_outside_a_placeholder():
    text = "[PERSON] und Seidel haben geschrieben. Die Person Seidel kommt nicht."
    scrubbed, entities = pseudonymize(text, [{"type": "PERSON", "value": "Seidel"}], ScrubOptions())
    assert scrubbed == "[PERSON] und [PERSON] haben geschrieben. Die Person [PERSON] kommt nicht."
    assert [e.value for e in entities] == ["Seidel"]

    # The bare word, where it is a word and not a placeholder.
    scrubbed, entities = pseudonymize(text, [{"type": "PERSON", "value": "Person"}], ScrubOptions())
    assert scrubbed == "[PERSON] und Seidel haben geschrieben. Die [PERSON] Seidel kommt nicht."
    assert [e.value for e in entities] == ["Person"]


def test_placeholders_survive_a_whole_scrub(monkeypatch):
    text = (
        "Fasse zusammen: [PERSON] hat [PERSON_2] am [DATUM] geschrieben, dass "
        "[PERSON] nicht kommt. Katrin Seidel weiß Bescheid."
    )
    persons, result = _persons(monkeypatch, text, ["[PERSON]", "PERSON", "Katrin Seidel"])
    assert persons == {"Katrin Seidel"}
    assert result.scrubbed.startswith(
        "Fasse zusammen: [PERSON] hat [PERSON_2] am [DATUM] geschrieben, dass [PERSON] nicht"
    )
    assert "[[" not in result.scrubbed
