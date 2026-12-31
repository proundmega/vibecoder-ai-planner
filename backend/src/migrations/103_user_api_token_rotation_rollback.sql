-- Rollback: 103_user_api_token_rotation_rollback.sql
-- Removes only the rotation lineage column and index; tokens remain intact.

DROP INDEX IF EXISTS idx_user_api_tokens_rotated_from;
ALTER TABLE user_api_tokens DROP COLUMN IF EXISTS rotated_from_id;
