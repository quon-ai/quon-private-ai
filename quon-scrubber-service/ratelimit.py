"""Lightweight in-process rate limiting for ``/auth/*`` (brute-force / abuse guard).

Fixed-window per-client-IP counters, no external dependency. Single-container
scope (state resets on restart) - enough to blunt credential stuffing, signup
abuse (each signup can mint a $5 sub-key) and password-reset flooding for the beta.

Client IP comes from ``CF-Connecting-IP`` (set by Cloudflare, not spoofable for
this deployment), then the left-most ``X-Forwarded-For``, then the socket peer.
"""

from __future__ import annotations

import threading
import time

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse

from config import settings

# (path-prefix, max requests, window seconds). First match wins. Generous enough
# that real users are unaffected, tight enough to stop automated abuse.
_RULES: list[tuple[str, int, int]] = [
    # The scrub-only demo, no account behind it: a human pastes a few texts,
    # a script pastes thousands. One full-length text costs seconds of
    # detection, so the allowance is small. The endpoint adds a process-wide
    # ceiling and runs one request at a time.
    ("/demo/scrub", 5, 60),
    ("/auth/login", 20, 60),
    ("/auth/register", 10, 3600),
    ("/auth/kdf", 60, 60),
    ("/auth/reset/request", 10, 3600),
    ("/auth/reset-password", 20, 3600),
    ("/auth/reset/material", 30, 3600),
    # Account self-service (all guard authToken-verified or email-gated actions).
    ("/auth/change-email/request", 5, 3600),
    ("/auth/change-email/confirm", 20, 3600),
    ("/auth/change-password", 10, 3600),
    ("/auth/recovery/rotate", 10, 3600),
    ("/auth/delete-account", 5, 3600),
    # Biometric unlock: GET fires once per unlock, PUT/DELETE on (rare) enrollment.
    ("/auth/bio", 30, 60),
    # Cloud OCR escalations are user-clicked one-offs (~$0.002/photo on the
    # user's own sub-key); this only blunts a scripted budget drain.
    ("/ocr/cloud", 30, 3600),
    # URL import: user-clicked "add a page as a document"; bounds a scripted
    # SSRF-probe / fetch-amplification loop.
    ("/fetch-url", 60, 3600),
    # Link previews: one call per web-search answer, each fanning out to a few
    # public pages - bounds using the instance as a scraping amplifier.
    ("/link-previews", 60, 3600),
    # Preview-image proxy: several per answer, and browsers cache them; the cap
    # bounds using the instance as an open image relay.
    ("/link-image", 300, 3600),
    # MCP tool proxy: consented tool calls during chats plus tools/list
    # discovery - generous, but bounds a runaway loop.
    ("/mcp/", 120, 60),
    ("/admin/", 60, 60),
    # Beta feedback: user-clicked; bounds a spam/email-amplification loop.
    ("/feedback", 10, 3600),
    # Agents CRUD + results polling (on app-open) - user-scoped, low frequency.
    ("/agents", 120, 60),
    # Connect-token management: opened from Settings, a few calls per visit.
    ("/auth/tokens", 120, 3600),
]


class _FixedWindow:
    def __init__(self) -> None:
        self._hits: dict[str, tuple[float, int]] = {}
        self._lock = threading.Lock()

    def allow(self, key: str, limit: int, window: int, now: float) -> bool:
        with self._lock:
            start, count = self._hits.get(key, (now, 0))
            if now - start >= window:
                start, count = now, 0
            count += 1
            self._hits[key] = (start, count)
            if len(self._hits) > 50_000:  # bound memory: drop windows that have expired
                for k in [k for k, (s, _) in list(self._hits.items()) if now - s >= window]:
                    self._hits.pop(k, None)
            return count <= limit

    def retry_after(self, key: str, window: int, now: float) -> int:
        """Whole seconds until the window for ``key`` resets (at least 1)."""
        with self._lock:
            start, _ = self._hits.get(key, (now, 0))
        return max(1, int(start + window - now + 0.999))


_limiter = _FixedWindow()


# Process-wide ceilings for endpoints with no account behind them. The rules
# above bound one client; this bounds all of them together.
_global = _FixedWindow()


def allow_global(name: str, limit: int, window: int) -> bool:
    return _global.allow(f"global:{name}", limit, window, time.time())


def _client_ip(request: Request) -> str:
    # CF-Connecting-IP only when the operator says the instance is behind
    # Cloudflare (which sets it itself); anywhere else it is client-controlled.
    if settings.trust_cf_connecting_ip:
        cf = request.headers.get("cf-connecting-ip")
        if cf:
            return cf.strip()
    # X-Forwarded-For: the RIGHTMOST hop is the one the proxy in front of us
    # appended (Caddy adds the peer address); everything left of it is whatever
    # the client chose to send.
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return xff.split(",")[-1].strip()
    return request.client.host if request.client else "unknown"


class RateLimitMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        if not settings.rate_limit_enabled:
            return await call_next(request)
        path = request.url.path
        for prefix, limit, window in _RULES:
            if path == prefix or path.startswith(prefix):
                key = f"{prefix}:{_client_ip(request)}"
                if not _limiter.allow(key, limit, window, time.time()):
                    return JSONResponse(
                        {"detail": "Too many requests — please slow down and try again shortly."},
                        status_code=429,
                    )
                break
        return await call_next(request)


class Slots:
    """A fixed number of holders at once. A caller that finds none free is
    refused immediately; nothing queues."""

    def __init__(self) -> None:
        self._held = 0
        self._lock = threading.Lock()

    def try_acquire(self, limit: int) -> bool:
        with self._lock:
            if self._held >= limit:
                return False
            self._held += 1
            return True

    def release(self) -> None:
        with self._lock:
            self._held = max(0, self._held - 1)


# The demo shares the detector with signed-in users. Its slots bound how much
# of it visitors can occupy at once.
demo_slots = Slots()


class KeyedSlots:
    """One holder per key at once; a second caller for the same key is refused."""

    def __init__(self) -> None:
        self._held: set[str] = set()
        self._lock = threading.Lock()

    def try_acquire(self, key: str) -> bool:
        with self._lock:
            if key in self._held:
                return False
            self._held.add(key)
            return True

    def release(self, key: str) -> None:
        with self._lock:
            self._held.discard(key)


# Connect tokens: a per-token request window and one /scrub in flight per token.
token_window = _FixedWindow()
token_slots = KeyedSlots()


# (path-prefix, max body bytes) for endpoints with no account behind them.
_BODY_LIMITS: list[tuple[str, int]] = [
    ("/demo/scrub", 64 * 1024),
]


def _body_limit_for(path: str) -> int | None:
    # /scrub is read at request time so SCRUB_MAX_BODY_BYTES (and tests) can move it.
    if path == "/scrub":
        return settings.scrub_max_body_bytes
    return next((n for prefix, n in _BODY_LIMITS if path.startswith(prefix)), None)


class BodyLimitMiddleware:
    """Refuse an oversized body on the listed paths before anything parses it.

    The body is read here, up to the limit, and replayed to the app, so a
    request without a Content-Length is bounded as well.
    """

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        limit = None
        if scope["type"] == "http":
            limit = _body_limit_for(scope["path"])
        if limit is None:
            await self.app(scope, receive, send)
            return

        async def refuse() -> None:
            response = JSONResponse({"detail": "request body too large"}, status_code=413)
            await response(scope, receive, send)

        declared = dict(scope["headers"]).get(b"content-length", b"")
        if declared.isdigit() and int(declared) > limit:
            await refuse()
            return

        body = b""
        more = True
        while more:
            message = await receive()
            if message["type"] != "http.request":
                return
            body += message.get("body", b"")
            more = message.get("more_body", False)
            if len(body) > limit:
                await refuse()
                return

        replayed = False

        async def replay():
            nonlocal replayed
            if not replayed:
                replayed = True
                return {"type": "http.request", "body": body, "more_body": False}
            return await receive()

        await self.app(scope, replay, send)
