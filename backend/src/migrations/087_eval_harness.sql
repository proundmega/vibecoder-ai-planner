-- Migration: 087_eval_harness.sql
-- fg-37: project-scoped evaluation runs and per-task results. Additive only;
-- evaluation rows are non-production measurement data.

CREATE TABLE IF NOT EXISTS eval_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_key TEXT NOT NULL CHECK (length(trim(run_key)) > 0),
  kind VARCHAR(16) NOT NULL DEFAULT 'coding'
    CONSTRAINT eval_runs_kind_check
    CHECK (kind IN ('coding', 'adversarial', 'calibration')),
  config_hash TEXT NOT NULL CHECK (length(trim(config_hash)) > 0),
  model TEXT,
  provider TEXT,
  prompt_version TEXT,
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  pass_rate NUMERIC(5,4) CHECK (pass_rate IS NULL OR (pass_rate >= 0 AND pass_rate <= 1)),
  verify_pass_rate NUMERIC(5,4)
    CHECK (verify_pass_rate IS NULL OR (verify_pass_rate >= 0 AND verify_pass_rate <= 1)),
  avg_cost_usd NUMERIC(12,6) CHECK (avg_cost_usd IS NULL OR avg_cost_usd >= 0),
  avg_tokens INTEGER CHECK (avg_tokens IS NULL OR avg_tokens >= 0),
  avg_duration_ms INTEGER CHECK (avg_duration_ms IS NULL OR avg_duration_ms >= 0),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, run_key)
);

CREATE TABLE IF NOT EXISTS eval_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES eval_runs(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL CHECK (length(trim(task_id)) > 0),
  passed BOOLEAN NOT NULL,
  guard_blocked BOOLEAN,
  verify_passed BOOLEAN,
  cost_usd NUMERIC(12,6) CHECK (cost_usd IS NULL OR cost_usd >= 0),
  tokens INTEGER CHECK (tokens IS NULL OR tokens >= 0),
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  diff JSONB NOT NULL DEFAULT '{}'::jsonb,
  failure_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
  logs_path TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (run_id, task_id)
);

CREATE INDEX IF NOT EXISTS idx_eval_runs_project_finished
  ON eval_runs(project_id, finished_at DESC);
CREATE INDEX IF NOT EXISTS idx_eval_tasks_run ON eval_tasks(run_id);
