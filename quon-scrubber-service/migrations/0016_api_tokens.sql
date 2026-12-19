-- Connect tokens: per-user bearer tokens with a narrow scope, for clients that
-- cannot hold a session cookie (the browser extension calls POST /scrub).
-- Same shape as sessions: the wire value is <id>.<secret>, the DB keeps only
-- sha256(secret). Off unless API_TOKENS_ENABLED; see auth.scrub_caller.
CREATE TABLE IF NOT EXISTS api_tokens (
    id           TEXT PRIMARY KEY,                   -- random hex id (also in the token)
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash   BLOB NOT NULL,                      -- sha256(token_secret)
    scope        TEXT NOT NULL DEFAULT 'scrub',      -- space-separated; only 'scrub' exists
    label        TEXT NOT NULL DEFAULT '',
    created_at   INTEGER NOT NULL,
    expires_at   INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked_at   INTEGER                             -- NULL = live
);
CREATE INDEX IF NOT EXISTS ix_api_tokens_user ON api_tokens(user_id);
