-- Rollback: 068_project_base_branch.sql

ALTER TABLE projects
  DROP COLUMN IF EXISTS base_branch;
