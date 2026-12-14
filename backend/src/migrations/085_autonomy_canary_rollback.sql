-- Rollback: 085_autonomy_canary.sql
-- Restores the closed role checks and removes the canary/decision additions.
-- Any `merger` rows must be removed or reassigned before this rollback runs.

ALTER TABLE autonomy_decisions
  DROP COLUMN IF EXISTS revert_incident_id,
  DROP COLUMN IF EXISTS merge_commit_sha,
  DROP COLUMN IF EXISTS merge_queue_id;

DROP INDEX IF EXISTS idx_autonomy_canary_evidence_lookup;
DROP TABLE IF EXISTS autonomy_canary_evidence;
DROP TABLE IF EXISTS autonomy_canary_projects;

ALTER TABLE autonomy_global_control
  DROP COLUMN IF EXISTS rollout_stage;

ALTER TABLE provider_models DROP CONSTRAINT IF EXISTS provider_models_roles_check;
ALTER TABLE provider_models ADD CONSTRAINT provider_models_roles_check
  CHECK (roles <@ ARRAY['worker', 'reviewer', 'planner']::TEXT[]);

ALTER TABLE agent_runtimes DROP CONSTRAINT IF EXISTS agent_runtimes_role_check;
ALTER TABLE agent_runtimes ADD CONSTRAINT agent_runtimes_role_check
  CHECK (role IN ('worker', 'reviewer', 'planner'));

ALTER TABLE agent_node_grants DROP CONSTRAINT IF EXISTS agent_node_grants_role_check;
ALTER TABLE agent_node_grants ADD CONSTRAINT agent_node_grants_role_check
  CHECK (role IN ('worker', 'reviewer', 'planner'));
