-- Rollback: 087_eval_harness.sql
DROP INDEX IF EXISTS idx_eval_tasks_run;
DROP INDEX IF EXISTS idx_eval_runs_project_finished;
DROP TABLE IF EXISTS eval_tasks;
DROP TABLE IF EXISTS eval_runs;
