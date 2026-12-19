#!/usr/bin/env bash
# The extension against the real QUON scrubber, not the mock (synthetic text only).
#
# Starts quon-scrubber-service from this repository on a throwaway
# database with connect tokens on, mints a token, builds the test extension
# with that backend's origin, and runs tests/real/.
#
# Name detection is on, as the extension expects of a server. GLINER_ENABLED=0
# runs the one spec for a server without it instead: documents are refused
# there and messages wait for review.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CORE="$(cd "$ROOT/.." && pwd -P)"
PORT="${QUON_REAL_PORT:-$(node "$ROOT/scripts/ports.mjs" real)}"
TMP="$(mktemp -d -t quon-ext-real)"
export DATABASE_PATH="$TMP/quon.db" COOKIE_SECURE=false API_TOKENS_ENABLED=true \
  RUNTIME_SETTINGS_PATH="$TMP/runtime_settings.json" LLM_ENRICHMENT=false PII_BACKEND=local \
  RATE_LIMIT_ENABLED=false OPENROUTER_API_KEY= SMTP_HOST= QUON_TEST_LIGHT_KDF=1
export GLINER_ENABLED="${GLINER_ENABLED:-1}"
printf '{}' > "$RUNTIME_SETTINGS_PATH"

cd "$CORE/quon-scrubber-service"
TOKEN="$(.venv/bin/python scripts/mint_test_token.py --email ext-e2e@example.test)"
.venv/bin/python -m uvicorn main:app --host 127.0.0.1 --port "$PORT" > "$TMP/backend.log" 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null; rm -rf "$TMP"' EXIT

# /health answers before detection is loaded; wait for pii_ready.
for _ in $(seq 1 300); do
  H="$(curl -fsS "http://localhost:$PORT/health" 2>/dev/null || true)"
  if echo "$H" | grep -q '"pii_ready": *true'; then
    # With GLiNER on, the frame asks for review until names are loaded.
    if [ "$GLINER_ENABLED" != "1" ] || echo "$H" | grep -q '"gliner_loaded": *true'; then break; fi
  fi
  sleep 1
done
curl -fsS "http://localhost:$PORT/health" | grep -q '"pii_ready": *true' || { tail -30 "$TMP/backend.log"; exit 1; }

cd "$ROOT"
QUON_EXT_TEST=1 QUON_EXT_BACKEND_ORIGIN="http://localhost:$PORT" node scripts/build.mjs
if [ "$GLINER_ENABLED" = "1" ]; then
  SPECS="tests/real/real-scrubber.spec.ts tests/real/latency.spec.ts"
else
  SPECS="tests/real/names-off.spec.ts"
fi
# shellcheck disable=SC2086
QUON_EXT_BACKEND="http://localhost:$PORT" QUON_EXT_TOKEN="$TOKEN" \
  npx playwright test $SPECS "$@"
