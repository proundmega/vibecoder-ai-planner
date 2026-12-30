-- Rollback: 097_qa_verifications_rollback.sql
-- Removes only the behavioral QA verification table and indexes.

DROP INDEX IF EXISTS idx_qa_verifications_claimed_runtime;
DROP INDEX IF EXISTS idx_qa_verifications_ticket_latest;
DROP INDEX IF EXISTS idx_qa_verifications_queue;
DROP TABLE IF EXISTS qa_verifications;
