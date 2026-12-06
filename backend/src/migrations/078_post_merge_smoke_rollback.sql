-- Rollback: 078_post_merge_smoke.sql
DROP TABLE IF EXISTS merge_smoke_jobs;
ALTER TABLE projects
  DROP CONSTRAINT IF EXISTS projects_post_merge_smoke_timeout_check,
  DROP CONSTRAINT IF EXISTS projects_post_merge_smoke_command_check,
  DROP COLUMN IF EXISTS post_merge_smoke_command,
  DROP COLUMN IF EXISTS post_merge_smoke_timeout_seconds;
