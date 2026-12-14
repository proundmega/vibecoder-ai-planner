-- Migration: 085_autonomy_canary.sql
-- fg-139: widen the closed agent role checks for the `merger` role and add
-- the autonomy canary rollout/evidence storage plus decision queue/merge
-- links. Additive only; `off` remains the default and `shadow` keeps its
-- fg-52 behavior.

ALTER TABLE agent_node_grants DROP CONSTRAINT IF EXISTS agent_node_grants_role_check;
ALTER TABLE agent_node_grants ADD CONSTRAINT agent_node_grants_role_check
  CHECK (role IN ('worker', 'reviewer', 'planner', 'merger'));

ALTER TABLE agent_runtimes DROP CONSTRAINT IF EXISTS agent_runtimes_role_check;
ALTER TABLE agent_runtimes ADD CONSTRAINT agent_runtimes_role_check
  CHECK (role IN ('worker', 'reviewer', 'planner', 'merger'));

ALTER TABLE provider_models DROP CONSTRAINT IF EXISTS provider_models_roles_check;
ALTER TABLE provider_models ADD CONSTRAINT provider_models_roles_check
  CHECK (roles <@ ARRAY['worker', 'reviewer', 'planner', 'merger']::TEXT[]);

ALTER TABLE autonomy_global_control
  ADD COLUMN IF NOT EXISTS rollout_stage VARCHAR(24) NOT NULL DEFAULT 'off'
    CONSTRAINT autonomy_global_control_rollout_stage_check
    CHECK (rollout_stage IN ('off', 'auto_approve', 'low_risk'));

CREATE TABLE IF NOT EXISTS autonomy_canary_projects (
  project_id BIGINT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  enabled_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS autonomy_canary_evidence (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT REFERENCES projects(id) ON DELETE CASCADE,
  kind VARCHAR(24) NOT NULL
    CHECK (kind IN ('shadow_smoke', 'calibration', 'security_review')),
  status VARCHAR(16) NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'superseded', 'rejected')),
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor_type VARCHAR(16) NOT NULL CHECK (actor_type IN ('system', 'agent', 'human')),
  actor_id TEXT,
  recorded_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_autonomy_canary_evidence_lookup
  ON autonomy_canary_evidence(project_id, kind, recorded_at DESC);

ALTER TABLE autonomy_decisions
  ADD COLUMN IF NOT EXISTS merge_queue_id UUID REFERENCES merge_queue(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS merge_commit_sha TEXT,
  ADD COLUMN IF NOT EXISTS revert_incident_id UUID REFERENCES merge_incidents(id) ON DELETE SET NULL;
