"""Create an active test account and a connect token in a throwaway database.

For end-to-end tests of clients that call POST /scrub with a bearer token,
against a backend started on the same DATABASE_PATH. Prints the token
(``<id>.<secret>``) on stdout and nothing else.

    DATABASE_PATH=/tmp/quon-e2e.db COOKIE_SECURE=false \\
        .venv/bin/python scripts/mint_test_token.py --email e2e@example.test

Refuses to run unless DATABASE_PATH is set explicitly in the environment and
COOKIE_SECURE is false, so it cannot write into a deployed instance's
database. The backend still needs API_TOKENS_ENABLED=true to accept the token.
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--email", default="e2e@example.test")
    parser.add_argument("--label", default="e2e")
    parser.add_argument("--ttl-days", type=int, default=None)
    args = parser.parse_args()

    if not os.environ.get("DATABASE_PATH"):
        print("refusing: set DATABASE_PATH to a throwaway database", file=sys.stderr)
        return 2

    from config import settings  # after the env check: config reads .env on import

    if settings.cookie_secure:
        print("refusing: COOKIE_SECURE is on, this looks like a deployment", file=sys.stderr)
        return 2

    import auth
    import crypto_server as crypto
    import db

    db.init_db()
    email = args.email.strip().lower()
    now = db.now_ms()
    ttl_days = args.ttl_days if args.ttl_days is not None else settings.api_token_ttl_days
    token_id = uuid.uuid4().hex
    secret = secrets.token_urlsafe(32)
    with db.transaction() as c:
        row = c.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
        if row is None:
            user_id = str(uuid.uuid4())
            # Nobody logs in as this account; the verifier only fills the column.
            salt = crypto.new_salt()
            c.execute(
                "INSERT INTO users(id, email, status, auth_verifier, auth_salt, created_at,"
                " activated_at, onboarding_pending) VALUES (?,?,?,?,?,?,?,0)",
                (user_id, email, "active", crypto.argon2_verifier(secrets.token_bytes(32), salt),
                 salt, now, now),
            )
            c.execute(
                "INSERT INTO user_keys(user_id, kdf, kdf_params, kdf_salt, wrap_pw,"
                " rec_salt, wrap_rec, updated_at) VALUES (?,?,?,?,?,?,?,?)",
                (user_id, "argon2id", json.dumps({"alg": "argon2id"}), secrets.token_bytes(16),
                 secrets.token_bytes(48), secrets.token_bytes(16), secrets.token_bytes(48), now),
            )
        else:
            user_id = row["id"]
            c.execute("UPDATE users SET status = 'active' WHERE id = ?", (user_id,))
        c.execute(
            "INSERT INTO api_tokens(id, user_id, token_hash, scope, label, created_at, expires_at)"
            " VALUES (?,?,?,?,?,?,?)",
            (token_id, user_id, crypto.sha256(secret.encode()), auth.API_TOKEN_SCOPE,
             args.label, now, now + ttl_days * 86_400_000),
        )
    print(f"{token_id}.{secret}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
