-- Migration: 103_user_api_token_rotation.sql
-- AUTH-2 lifecycle (fg-176): link a rotated replacement token to the token it
-- replaced. The original token is revoked in the same transaction. The unique
-- partial index guarantees at most one replacement per token even if two
-- rotation requests race; raw tokens are still never stored (hash/prefix only).

ALTER TABLE user_api_tokens
  ADD COLUMN IF NOT EXISTS rotated_from_id BIGINT REFERENCES user_api_tokens(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_api_tokens_rotated_from
  ON user_api_tokens(rotated_from_id)
  WHERE rotated_from_id IS NOT NULL;
