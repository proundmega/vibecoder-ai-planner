-- Rollback: 077_post_merge_deploy_environment.sql
ALTER TABLE projects
  DROP CONSTRAINT IF EXISTS projects_post_merge_deploy_environment_check,
  DROP COLUMN IF EXISTS post_merge_deploy_environment;
