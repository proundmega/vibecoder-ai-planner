-- Rollback: 104_runtime_credentials_rollback.sql
-- Removes only the additive fg-177 runtime credential table. Existing node
-- credentials, runtimes and grants are untouched.

DROP INDEX IF EXISTS idx_agent_runtime_credentials_expiry;
DROP INDEX IF EXISTS idx_agent_runtime_credentials_runtime;
DROP INDEX IF EXISTS idx_agent_runtime_credentials_prefix;
DROP INDEX IF EXISTS uq_agent_runtime_credentials_active;
DROP TABLE IF EXISTS agent_runtime_credentials;
