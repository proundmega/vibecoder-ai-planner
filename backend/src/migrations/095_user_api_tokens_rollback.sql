-- Rollback: 095_user_api_tokens_rollback.sql
-- Removes only the AUTH-2 personal access token table and indexes.

DROP INDEX IF EXISTS idx_user_api_tokens_user_active;
DROP INDEX IF EXISTS idx_user_api_tokens_user_created;
DROP TABLE IF EXISTS user_api_tokens;
