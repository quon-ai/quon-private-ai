"""Connect tokens: scrub-only bearer credentials for the browser extension.

Off unless API_TOKENS_ENABLED. A token opens POST /scrub and no other route;
any Authorization header on /scrub selects the token path and the session
cookie is ignored. The detector is stubbed: these tests are about who may
call /scrub, not what it finds.
"""

from __future__ import annotations

import asyncio

import httpx
import pytest
from conftest import b64, make_active_user

import crypto_server as crypto
import db
import ratelimit
import scrubber
from config import settings
from models import ScrubMetadata, ScrubResponse

TEXT = "Bitte ruf Erika Beispiel unter 0170 0000000 an."


async def _stub_scrub(text, options):
    return ScrubResponse(
        scrubbed="[REDACTED]",
        original_length=len(text),
        scrubbed_length=10,
        entities=[],
        metadata=ScrubMetadata(
            model_used="stub", processing_time_ms=0, fallback_mode=False, language_detected="de"
        ),
    )


@pytest.fixture
def client(quon_client, monkeypatch):
    monkeypatch.setattr(settings, "api_tokens_enabled", True)
    monkeypatch.setattr(scrubber, "scrub", _stub_scrub)
    monkeypatch.setattr(ratelimit, "token_window", ratelimit._FixedWindow())
    monkeypatch.setattr(ratelimit, "token_slots", ratelimit.KeyedSlots())
    return quon_client


def _mint(c, csrf: dict, label: str = "Laptop") -> dict:
    r = c.post("/auth/tokens", json={"label": label}, headers=csrf)
    assert r.status_code == 201, r.text
    return r.json()


def _bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _scrub_with(c, token: str, text: str = TEXT):
    """POST /scrub with the bearer only: no cookie, no CSRF header."""
    c.cookies.clear()
    return c.post("/scrub", json={"text": text}, headers=_bearer(token))


def _user_id(email: str) -> str:
    with db.get_conn() as conn:
        return conn.execute("SELECT id FROM users WHERE email=?", (email,)).fetchone()["id"]


# --- management routes -------------------------------------------------------


def test_create_list_revoke(client):
    csrf = make_active_user(client, "tok1@x.de")
    created = _mint(client, csrf, "  Laptop Chrome  ")
    assert created["label"] == "Laptop Chrome"
    assert created["token"].startswith(created["id"] + ".")
    assert created["expires_at"] - created["created_at"] == settings.api_token_ttl_days * 86_400_000

    listed = client.get("/auth/tokens").json()
    assert [t["id"] for t in listed] == [created["id"]]
    assert set(listed[0]) == {"id", "label", "created_at", "expires_at", "last_used_at"}
    assert listed[0]["last_used_at"] is None

    assert client.delete(f"/auth/tokens/{created['id']}", headers=csrf).status_code == 200
    assert client.get("/auth/tokens").json() == []
    assert client.delete(f"/auth/tokens/{created['id']}", headers=csrf).status_code == 404


def test_secret_is_returned_once_and_stored_hashed(client):
    csrf = make_active_user(client, "tok2@x.de")
    created = _mint(client, csrf)
    secret = created["token"].split(".", 1)[1]
    assert secret not in client.get("/auth/tokens").text
    with db.get_conn() as conn:
        row = dict(conn.execute("SELECT * FROM api_tokens WHERE id=?", (created["id"],)).fetchone())
    assert row["token_hash"] == crypto.sha256(secret.encode())
    assert row["scope"] == "scrub"
    assert all(secret not in str(v) for k, v in row.items() if k != "token_hash")


def test_management_needs_session_and_csrf(client):
    csrf = make_active_user(client, "tok3@x.de")
    assert client.post("/auth/tokens", json={"label": "x"}).status_code == 403
    token = _mint(client, csrf)["token"]
    client.cookies.clear()
    assert client.get("/auth/tokens").status_code == 401
    # A connect token does not manage connect tokens.
    assert client.get("/auth/tokens", headers=_bearer(token)).status_code == 401
    assert client.post("/auth/tokens", json={"label": "x"}, headers=_bearer(token)).status_code == 401


def test_max_tokens_per_user(client, monkeypatch):
    monkeypatch.setattr(settings, "api_token_max_per_user", 2)
    csrf = make_active_user(client, "tok4@x.de")
    first = _mint(client, csrf)
    _mint(client, csrf)
    assert client.post("/auth/tokens", json={"label": "3"}, headers=csrf).status_code == 409
    client.delete(f"/auth/tokens/{first['id']}", headers=csrf)
    assert client.post("/auth/tokens", json={"label": "3"}, headers=csrf).status_code == 201


def test_cannot_revoke_another_users_token(client):
    csrf_a = make_active_user(client, "owner@x.de", b"A" * 32)
    token_id = _mint(client, csrf_a)["id"]
    csrf_b = make_active_user(client, "other@x.de", b"B" * 32)
    assert client.delete(f"/auth/tokens/{token_id}", headers=csrf_b).status_code == 404
    with db.get_conn() as conn:
        assert conn.execute(
            "SELECT revoked_at FROM api_tokens WHERE id=?", (token_id,)
        ).fetchone()["revoked_at"] is None


def test_routes_are_404_when_disabled(client, monkeypatch):
    csrf = make_active_user(client, "tok5@x.de")
    monkeypatch.setattr(settings, "api_tokens_enabled", False)
    assert client.get("/auth/tokens").status_code == 404
    assert client.post("/auth/tokens", json={"label": "x"}, headers=csrf).status_code == 404
    assert client.delete("/auth/tokens/abc", headers=csrf).status_code == 404


def test_health_reports_the_flag(client, monkeypatch):
    assert client.get("/health").json()["api_tokens_enabled"] is True
    monkeypatch.setattr(settings, "api_tokens_enabled", False)
    assert client.get("/health").json()["api_tokens_enabled"] is False


# --- POST /scrub with a token --------------------------------------------------


def test_bearer_scrubs_without_cookie(client):
    csrf = make_active_user(client, "tok6@x.de")
    created = _mint(client, csrf)
    r = _scrub_with(client, created["token"])
    assert r.status_code == 200, r.text
    assert r.json()["scrubbed"] == "[REDACTED]"
    with db.get_conn() as conn:
        used = conn.execute(
            "SELECT last_used_at FROM api_tokens WHERE id=?", (created["id"],)
        ).fetchone()["last_used_at"]
    assert used is not None


def test_last_used_is_written_at_most_every_five_minutes(client):
    csrf = make_active_user(client, "tok7@x.de")
    created = _mint(client, csrf)
    _scrub_with(client, created["token"])
    with db.get_conn() as conn:
        conn.execute("UPDATE api_tokens SET last_used_at=? WHERE id=?", (123, created["id"]))
    # Older than five minutes: the next use writes it again.
    _scrub_with(client, created["token"])
    with db.get_conn() as conn:
        fresh = conn.execute(
            "SELECT last_used_at FROM api_tokens WHERE id=?", (created["id"],)
        ).fetchone()["last_used_at"]
        assert fresh > 123
        conn.execute("UPDATE api_tokens SET last_used_at=? WHERE id=?", (fresh - 1000, created["id"]))
    _scrub_with(client, created["token"])
    with db.get_conn() as conn:
        assert conn.execute(
            "SELECT last_used_at FROM api_tokens WHERE id=?", (created["id"],)
        ).fetchone()["last_used_at"] == fresh - 1000


def test_session_still_scrubs_without_authorization_header(client):
    csrf = make_active_user(client, "tok8@x.de")
    assert client.post("/scrub", json={"text": TEXT}, headers=csrf).status_code == 200
    assert client.post("/scrub", json={"text": TEXT}).status_code == 403  # CSRF still enforced


def test_bearer_is_refused_when_disabled(client, monkeypatch):
    csrf = make_active_user(client, "tok9@x.de")
    token = _mint(client, csrf)["token"]
    monkeypatch.setattr(settings, "api_tokens_enabled", False)
    r = _scrub_with(client, token)
    assert r.status_code == 401
    assert r.json()["detail"] == "api tokens are disabled on this server"
    assert r.headers["www-authenticate"] == "Bearer"


@pytest.mark.parametrize(
    "header",
    [
        "Bearer nope",
        "Basic dXNlcjpwYXNz",
        "",
        "bearer {token}",
        "Bearer {token} ",
        "Bearer {token_id}.",
        "Bearer {token_id}.{secret}x",
        "Bearer {other_id}.{secret}",
    ],
)
def test_bad_authorization_never_falls_back_to_the_cookie(client, header):
    csrf = make_active_user(client, "tok10@x.de")
    created = _mint(client, csrf)
    token_id, secret = created["token"].split(".", 1)
    value = header.format(
        token=created["token"], token_id=token_id, secret=secret, other_id="0" * 32
    )
    # The session cookie and CSRF header are valid; the Authorization header wins.
    r = client.post("/scrub", json={"text": TEXT}, headers={**csrf, "Authorization": value})
    assert r.status_code == 401, (value, r.status_code)


def test_wrong_secret_is_refused(client):
    csrf = make_active_user(client, "tok11@x.de")
    token_id = _mint(client, csrf)["id"]
    forged = f"{token_id}.{'A' * 43}"
    assert _scrub_with(client, forged).status_code == 401


def test_revoked_token_is_refused(client):
    csrf = make_active_user(client, "tok12@x.de")
    created = _mint(client, csrf)
    client.delete(f"/auth/tokens/{created['id']}", headers=csrf)
    r = _scrub_with(client, created["token"])
    assert r.status_code == 401 and r.json()["detail"] == "token revoked"


def test_expired_token_is_refused(client):
    csrf = make_active_user(client, "tok13@x.de")
    created = _mint(client, csrf)
    with db.get_conn() as conn:
        conn.execute("UPDATE api_tokens SET expires_at=? WHERE id=?", (db.now_ms() - 1, created["id"]))
    r = _scrub_with(client, created["token"])
    assert r.status_code == 401 and r.json()["detail"] == "token expired"


def test_inactive_account_is_refused(client):
    csrf = make_active_user(client, "tok14@x.de")
    created = _mint(client, csrf)
    with db.get_conn() as conn:
        conn.execute("UPDATE users SET status='suspended' WHERE email='tok14@x.de'")
    r = _scrub_with(client, created["token"])
    assert r.status_code == 401 and r.json()["detail"] == "account not active"


def test_token_without_scrub_scope_is_refused(client):
    csrf = make_active_user(client, "tok15@x.de")
    created = _mint(client, csrf)
    with db.get_conn() as conn:
        conn.execute("UPDATE api_tokens SET scope='other' WHERE id=?", (created["id"],))
    assert _scrub_with(client, created["token"]).status_code == 403


# --- revocation on credential and status changes ------------------------------


def test_password_change_revokes_tokens(client):
    csrf = make_active_user(client, "tok16@x.de")
    token = _mint(client, csrf)["token"]
    body = {
        "current_auth_token": b64(b"A" * 32),
        "auth_token": b64(b"N" * 32),
        "kdf_salt": b64(b"T" * 16),
        "kdf_params": {"alg": "argon2id"},
        "wrap_pw": b64(b"P" * 48),
    }
    assert client.post("/auth/change-password", json=body, headers=csrf).status_code == 200
    assert _scrub_with(client, token).status_code == 401


def test_password_reset_revokes_tokens(client):
    csrf = make_active_user(client, "tok17@x.de")
    token = _mint(client, csrf)["token"]
    client.post("/auth/reset/request", json={"email": "tok17@x.de"})
    reset = client.captured[("reset", "tok17@x.de")]
    body = {
        "token": reset,
        "auth_token": b64(b"N" * 32),
        "kdf_salt": b64(b"T" * 16),
        "kdf_params": {"alg": "argon2id"},
        "wrap_pw": b64(b"P" * 48),
    }
    assert client.post("/auth/reset-password", json=body).status_code == 200
    assert _scrub_with(client, token).status_code == 401


def test_account_deletion_removes_tokens(client):
    csrf = make_active_user(client, "tok18@x.de")
    token = _mint(client, csrf)["token"]
    r = client.post("/auth/delete-account", json={"auth_token": b64(b"A" * 32)}, headers=csrf)
    assert r.status_code == 200
    with db.get_conn() as conn:
        assert conn.execute("SELECT COUNT(*) AS n FROM api_tokens").fetchone()["n"] == 0
    assert _scrub_with(client, token).status_code == 401


def test_suspension_revokes_tokens_for_good(client):
    make_active_user(client, "admin@x.de", b"A" * 32)  # first account is the admin
    user_csrf = make_active_user(client, "tok19@x.de", b"B" * 32)
    token = _mint(client, user_csrf)["token"]
    uid = _user_id("tok19@x.de")

    r = client.post("/auth/login", json={"email": "admin@x.de", "auth_token": b64(b"A" * 32)})
    admin_csrf = {"X-QUON-CSRF": client.cookies.get("quon_csrf")}
    assert r.status_code == 200
    for status in ("suspended", "active"):
        r = client.post(f"/admin/users/{uid}/status", json={"status": status}, headers=admin_csrf)
        assert r.status_code == 200
    # Re-activated, but the token stays revoked.
    r = _scrub_with(client, token)
    assert r.status_code == 401 and r.json()["detail"] == "token revoked"


# --- limits ----------------------------------------------------------------------


def test_per_token_rate_limit(client, monkeypatch):
    monkeypatch.setattr(settings, "api_token_scrub_per_minute", 2)
    csrf = make_active_user(client, "tok20@x.de")
    token = _mint(client, csrf)["token"]
    codes = [_scrub_with(client, token).status_code for _ in range(3)]
    assert codes == [200, 200, 429]
    r = _scrub_with(client, token)
    assert 1 <= int(r.headers["retry-after"]) <= 60
    # Another token of the same user has its own window.
    client.cookies.clear()
    csrf = make_active_user(client, "tok20b@x.de")
    other = _mint(client, csrf)["token"]
    assert _scrub_with(client, other).status_code == 200


def test_held_slot_refuses_a_second_request(client):
    csrf = make_active_user(client, "tok21@x.de")
    created = _mint(client, csrf)
    assert ratelimit.token_slots.try_acquire(created["id"])
    r = _scrub_with(client, created["token"])
    assert r.status_code == 429 and r.headers["retry-after"] == "1"
    ratelimit.token_slots.release(created["id"])
    assert _scrub_with(client, created["token"]).status_code == 200


def test_concurrent_requests_on_one_token(client, monkeypatch):
    csrf = make_active_user(client, "tok22@x.de")
    token = _mint(client, csrf)["token"]
    from main import app

    async def scenario():
        gate = asyncio.Event()
        entered = asyncio.Event()

        async def slow_scrub(text, options):
            entered.set()
            await gate.wait()
            return await _stub_scrub(text, options)

        monkeypatch.setattr(scrubber, "scrub", slow_scrub)
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
            first = asyncio.create_task(
                ac.post("/scrub", json={"text": TEXT}, headers=_bearer(token))
            )
            await asyncio.wait_for(entered.wait(), 5)
            second = await ac.post("/scrub", json={"text": TEXT}, headers=_bearer(token))
            gate.set()
            done = await first
            third = await ac.post("/scrub", json={"text": TEXT}, headers=_bearer(token))
        return done.status_code, second, third.status_code

    first, second, third = asyncio.run(scenario())
    assert first == 200
    assert second.status_code == 429 and second.headers["retry-after"] == "1"
    assert third == 200  # the slot was released when the first request finished


def test_text_over_max_length_is_413_and_frees_the_slot(client, monkeypatch):
    monkeypatch.setattr(settings, "max_text_length", 50)
    csrf = make_active_user(client, "tok23@x.de")
    token = _mint(client, csrf)["token"]
    assert _scrub_with(client, token, "x" * 51).status_code == 413
    assert _scrub_with(client, token, "x" * 50).status_code == 200


def test_session_scrub_also_refuses_over_max_length(client, monkeypatch):
    monkeypatch.setattr(settings, "max_text_length", 50)
    csrf = make_active_user(client, "tok24@x.de")
    assert client.post("/scrub", json={"text": "x" * 51}, headers=csrf).status_code == 413


def test_scrub_body_cap(client, monkeypatch):
    monkeypatch.setattr(settings, "scrub_max_body_bytes", 1024)
    csrf = make_active_user(client, "tok25@x.de")
    token = _mint(client, csrf)["token"]
    r = _scrub_with(client, token, "x" * 2000)
    assert r.status_code == 413 and r.json()["detail"] == "request body too large"
    assert _scrub_with(client, token, "x" * 500).status_code == 200


def test_default_body_cap_fits_the_apps_largest_piece(client):
    """The app splits at 12000 characters; a piece of multi-byte text plus a
    long always-redact list stays well under the default cap."""
    csrf = make_active_user(client, "tok26@x.de")
    body = {
        "text": "ü€" * 6000,
        "options": {"always_redact": ["Musterstraße 12"] * 500, "placeholder_style": "indexed"},
    }
    assert client.post("/scrub", json=body, headers=csrf).status_code == 200


# --- no other route accepts a token ------------------------------------------


def _walk_routes(routes, prefix: str = ""):
    from fastapi.routing import APIRoute

    for route in routes:
        if isinstance(route, APIRoute):
            yield prefix + route.path, route
        elif hasattr(route, "original_router"):  # an included router, unflattened
            yield from _walk_routes(
                route.original_router.routes, prefix + route.include_context.prefix
            )
        elif hasattr(route, "routes") and getattr(route, "routes", None):
            yield from _walk_routes(route.routes, prefix + getattr(route, "path", ""))


def test_a_token_opens_no_route_but_scrub(client, monkeypatch):
    from main import app

    monkeypatch.setattr(settings, "admin_token", "")
    csrf = make_active_user(client, "walker@x.de")
    token = _mint(client, csrf)["token"]
    client.cookies.clear()

    walked = list(_walk_routes(app.routes))
    paths = {p for p, _ in walked}
    # Guard against the walk silently covering less than the app serves.
    assert set(app.openapi()["paths"]) <= paths
    assert {"/auth/tokens", "/auth/me", "/admin/users"} <= paths

    checked = []
    for path, route in walked:
        if path == "/scrub":
            continue
        concrete = path
        for name in route.param_convertors:
            concrete = concrete.replace("{" + name + "}", "x").replace(
                "{" + name + ":path}", "x"
            )
        for method in sorted(route.methods - {"HEAD", "OPTIONS"}):
            kwargs = {"json": {}} if method in {"POST", "PUT", "PATCH", "DELETE"} else {}
            anon = client.request(method, concrete, **kwargs)
            if 200 <= anon.status_code < 300:
                continue  # public: a bearer adds nothing
            r = client.request(method, concrete, headers=_bearer(token), **kwargs)
            assert not 200 <= r.status_code < 300, (method, path, r.status_code)
            checked.append((method, path))
    # The walk reached the authenticated surface, not just a handful of routes.
    assert len(checked) > 40, checked
    assert ("GET", "/auth/me") in checked and ("GET", "/auth/tokens") in checked
    # And the token itself was valid the whole time.
    assert _scrub_with(client, token).status_code == 200


# --- scripts/mint_test_token.py ------------------------------------------------


def _run_mint(env_extra: dict):
    import os
    import subprocess
    import sys
    from pathlib import Path

    root = Path(__file__).resolve().parent.parent
    env = {k: v for k, v in os.environ.items() if k not in {"DATABASE_PATH", "COOKIE_SECURE"}}
    env.update(env_extra)
    return subprocess.run(
        [sys.executable, str(root / "scripts" / "mint_test_token.py"), "--email", "mint@x.de"],
        cwd=root, env=env, capture_output=True, text=True, timeout=120,
    )


def test_mint_script_creates_a_working_token(client):
    proc = _run_mint({"DATABASE_PATH": settings.database_path, "COOKIE_SECURE": "false"})
    assert proc.returncode == 0, proc.stderr
    token = proc.stdout.strip()
    assert _scrub_with(client, token).status_code == 200


def test_mint_script_refuses_outside_tests(tmp_path):
    secure = _run_mint({"DATABASE_PATH": str(tmp_path / "x.db"), "COOKIE_SECURE": "true"})
    assert secure.returncode == 2 and "COOKIE_SECURE" in secure.stderr
    unset = _run_mint({"COOKIE_SECURE": "false"})
    assert unset.returncode == 2 and "DATABASE_PATH" in unset.stderr
    assert not (tmp_path / "x.db").exists()
