-- Rollback: 070_merge_queue.sql

DROP TABLE IF EXISTS merge_queue;

ALTER TABLE projects
  DROP COLUMN IF EXISTS merge_checks_required,
  DROP COLUMN IF EXISTS merge_require_checks,
  DROP COLUMN IF EXISTS merge_method;
