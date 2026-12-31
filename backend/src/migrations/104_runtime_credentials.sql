-- Migration: 104_runtime_credentials.sql
-- fg-177 (fg-54 D2): backend-issued per-runtime credentials. Replace the
-- shared node credential + X-Agent-Runtime selection on runtime-scoped routes
-- with a credential bound to one runtime. Additive only: node credentials,
-- grants and existing runtime rows are untouched.

-- Rows are retained for rotation/audit history and removed when their runtime
-- is deleted (ON DELETE CASCADE); scheduled cleanup of expired/revoked rows is
-- deferred to fg-177 D5.
CREATE TABLE IF NOT EXISTS agent_runtime_credentials (
  id BIGSERIAL PRIMARY KEY,
  runtime_id BIGINT NOT NULL REFERENCES agent_runtimes(id) ON DELETE CASCADE,
  token_prefix VARCHAR(16) NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  rotated_at TIMESTAMPTZ,
  replaced_by_id BIGINT REFERENCES agent_runtime_credentials(id) ON DELETE SET NULL,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- At most one active credential per runtime. Rotation revokes the previous
-- credential in the same transaction before inserting the replacement.
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_runtime_credentials_active
  ON agent_runtime_credentials(runtime_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_agent_runtime_credentials_prefix
  ON agent_runtime_credentials(token_prefix);
CREATE INDEX IF NOT EXISTS idx_agent_runtime_credentials_runtime
  ON agent_runtime_credentials(runtime_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_runtime_credentials_expiry
  ON agent_runtime_credentials(expires_at)
  WHERE revoked_at IS NULL;
