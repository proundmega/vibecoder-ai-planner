-- Migration: 095_user_api_tokens.sql
-- AUTH-2: scoped, expiring personal/CI API tokens for human users.
-- Only the SHA-256 token hash and a short lookup prefix are stored; the raw
-- token is returned once at creation and can never be recovered.

CREATE TABLE IF NOT EXISTS user_api_tokens (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  token_prefix VARCHAR(16) NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  scopes TEXT[] NOT NULL DEFAULT ARRAY['read']::TEXT[],
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT user_api_tokens_scopes_check CHECK (
    cardinality(scopes) > 0
    AND scopes <@ ARRAY['read', 'write']::TEXT[]
  )
);

CREATE INDEX IF NOT EXISTS idx_user_api_tokens_user_created
  ON user_api_tokens(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_api_tokens_user_active
  ON user_api_tokens(user_id)
  WHERE revoked_at IS NULL;
