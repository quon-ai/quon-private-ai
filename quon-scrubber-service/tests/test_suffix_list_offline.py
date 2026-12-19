"""E-mail detection reads the public suffix list bundled with tldextract.

tldextract's default extractor downloads the list from publicsuffix.org, then
GitHub, whenever its cache is empty, with no timeout of its own. A fresh
container has an empty cache, and on a network that drops packets the first
message holding an address waits until the operating system gives up.
"""

from __future__ import annotations

import pytest
import requests
import tldextract

import fallback
import ner

_TEXT = "Please write to anna.schmidt@firma.de about the contract."


@pytest.fixture
def downloads(tmp_path, monkeypatch):
    """The default extractor on an empty cache, every download refused and recorded."""
    attempts: list[str] = []

    def refuse(self, request, **kwargs):
        attempts.append(request.url)
        raise requests.exceptions.ConnectionError("downloads are refused in this test")

    monkeypatch.setattr(requests.adapters.HTTPAdapter, "send", refuse)
    monkeypatch.setattr(tldextract, "extract", tldextract.TLDExtract(cache_dir=str(tmp_path)))
    return attempts


def test_the_safety_net_checks_addresses_without_a_download(downloads, monkeypatch):
    monkeypatch.setattr(fallback, "_recognizers", None)
    found = {d["value"] for d in fallback.detect_safety_net(_TEXT) if d["type"] == "EMAIL"}
    assert found == {"anna.schmidt@firma.de"}
    assert downloads == [], "the e-mail check tried to download the suffix list"


def test_the_ner_engine_checks_addresses_without_a_download(downloads):
    ner.warmup()
    if not ner.is_ready():
        pytest.skip("spaCy NER models not installed")
    found = {d["value"] for d in ner.detect_ner(_TEXT, "en") if d["type"] == "EMAIL"}
    assert found == {"anna.schmidt@firma.de"}
    assert downloads == [], "the e-mail check tried to download the suffix list"


@pytest.mark.parametrize(
    ("value", "valid"),
    [
        ("anna.schmidt@firma.de", True),
        ("j.doe@mail.example.co.uk", True),
        ("info@" + "mail." * 20 + "firma.de", True),
        ("admin@intranet", False),
        ("admin@" + "host." * 20 + "intranet", False),
        # tldextract ends the host at "?", as in Presidio's own check.
        ("AAA?Alena.a@b.de", False),
    ],
)
def test_an_address_needs_a_public_suffix(downloads, value, valid):
    assert fallback.email_has_public_suffix(value) is valid
    assert downloads == []
