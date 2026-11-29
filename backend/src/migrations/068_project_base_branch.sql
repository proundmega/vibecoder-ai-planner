-- Migration: 068_project_base_branch.sql
-- fg-36a: a project-level base branch override. Resolution order is
-- active repo profile > this column > the connected repository default >
-- main. The API validates the branch name; the resolver skips invalid legacy
-- values and falls through.

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS base_branch TEXT
    CHECK (
      base_branch IS NULL
      OR (char_length(base_branch) > 0 AND char_length(base_branch) <= 200)
    );
