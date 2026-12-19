#!/usr/bin/env bash
# A local QUON backend with connect tokens on, for trying the extension on the
# real site with synthetic text. It also builds dist/ as a probe variant that
# arrives already connected to this server: load it unpacked, nothing to paste.
#
# State lives in .tmp/probe/ (git-ignored), so the key, and with it the loaded
# extension, survives a restart. --fresh wipes it and mints a new key; reload
# the extension afterwards.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CORE="$(cd "$ROOT/.." && pwd -P)"
PORT="${QUON_PROBE_PORT:-$(node "$ROOT/scripts/ports.mjs" probe)}"
STATE="$ROOT/.tmp/probe"
[[ "${1:-}" == "--fresh" ]] && rm -rf "$STATE"
mkdir -p "$STATE" && chmod 700 "$STATE"
export DATABASE_PATH="$STATE/quon.db" COOKIE_SECURE=false API_TOKENS_ENABLED=true \
  RUNTIME_SETTINGS_PATH="$STATE/runtime_settings.json" LLM_ENRICHMENT=false PII_BACKEND=local \
  OPENROUTER_API_KEY= SMTP_HOST= GLINER_ENABLED="${GLINER_ENABLED:-1}"
[[ -f "$RUNTIME_SETTINGS_PATH" ]] || printf '{}' > "$RUNTIME_SETTINGS_PATH"

SEED="$STATE/seed.json"
if [[ ! -f "$SEED" ]]; then
  TOKEN="$(cd "$CORE/quon-scrubber-service" && .venv/bin/python scripts/mint_test_token.py --email probe@example.test)"
  (umask 077 && printf '{"apiBase":"http://localhost:%s","token":"%s"}\n' "$PORT" "$TOKEN" > "$SEED")
  unset TOKEN
fi
(cd "$ROOT" && QUON_EXT_SEED="$SEED" node scripts/build.mjs)
echo "Server address: http://localhost:$PORT"
echo "Extension:      $ROOT/dist (already connected; load it unpacked)"
echo "(wait for pii_ready on /health before the first message)"
cd "$CORE/quon-scrubber-service"
exec .venv/bin/python -m uvicorn main:app --host 127.0.0.1 --port "$PORT"
