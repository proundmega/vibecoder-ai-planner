-- Migration: 077_post_merge_deploy_environment.sql
-- fg-114 (fg-36 D13a): opt-in deploy-preview environment for post-merge verification.
-- Additive only: existing projects keep deploy polling off.

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS post_merge_deploy_environment TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'projects_post_merge_deploy_environment_check'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_post_merge_deploy_environment_check
      CHECK (
        post_merge_deploy_environment IS NULL
        OR length(btrim(post_merge_deploy_environment)) BETWEEN 1 AND 100
      );
  END IF;
END $$;
