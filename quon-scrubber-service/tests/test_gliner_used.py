"""metadata.gliner_used says whether the name model scored the whole text.

A GLiNER pass that fails returns no detections, which looks the same as a text
without names. Clients that must not pass a document on without name detection
(the browser extension) read this field instead.
"""

from __future__ import annotations

import asyncio

import gliner_detect
from config import settings
from models import ScrubOptions
from scrubber import scrub

TEXT = "Bitte schick die Unterlagen an Bernd Beispielmann in Musterstadt."


class _Model:
    def __init__(self, fail: bool):
        self.fail = fail

    def predict_entities(self, chunk, labels, threshold):
        if self.fail:
            raise RuntimeError("synthetic failure")
        return []


def _run(monkeypatch, *, enabled: bool, model) -> bool:
    monkeypatch.setattr(settings, "gliner_enabled", enabled)
    monkeypatch.setattr(gliner_detect, "_model", model)
    r = asyncio.run(scrub(TEXT, ScrubOptions(language="de")))
    return r.metadata.gliner_used


def test_a_complete_pass_reports_gliner_used(monkeypatch):
    assert _run(monkeypatch, enabled=True, model=_Model(fail=False)) is True


def test_a_failed_pass_reports_gliner_not_used(monkeypatch):
    assert _run(monkeypatch, enabled=True, model=_Model(fail=True)) is False


def test_a_model_that_did_not_load_reports_gliner_not_used(monkeypatch):
    # False is the cached sentinel of a failed load.
    assert _run(monkeypatch, enabled=True, model=False) is False


def test_gliner_switched_off_reports_gliner_not_used(monkeypatch):
    assert _run(monkeypatch, enabled=False, model=_Model(fail=False)) is False


def test_a_failure_is_not_carried_into_the_next_request(monkeypatch):
    assert _run(monkeypatch, enabled=True, model=_Model(fail=True)) is False
    assert _run(monkeypatch, enabled=True, model=_Model(fail=False)) is True
