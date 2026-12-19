-- Migration: 093_autonomy_samples_cohorts.sql
-- fg-156: risk-tier policy template metadata, multi-project rollout cohorts
-- and pauses, deterministic human audit samples and append-only autonomy
-- audit events. Additive only; fg-52/fg-139 defaults stay off/shadow.

ALTER TABLE project_autonomy_policies
  ADD COLUMN IF NOT EXISTS policy_template VARCHAR(32) NOT NULL DEFAULT 'conservative',
  ADD COLUMN IF NOT EXISTS template_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS sample_rate NUMERIC(5,2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'project_autonomy_policies_template_check'
       AND conrelid = 'project_autonomy_policies'::regclass
  ) THEN
    ALTER TABLE project_autonomy_policies
      ADD CONSTRAINT project_autonomy_policies_template_check
      CHECK (policy_template IN ('conservative', 'standard', 'high_throughput'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'project_autonomy_policies_sample_rate_check'
       AND conrelid = 'project_autonomy_policies'::regclass
  ) THEN
    ALTER TABLE project_autonomy_policies
      ADD CONSTRAINT project_autonomy_policies_sample_rate_check
      CHECK (sample_rate IS NULL OR (sample_rate >= 0 AND sample_rate <= 100));
  END IF;
END $$;

ALTER TABLE autonomy_decisions
  ADD COLUMN IF NOT EXISTS policy_template VARCHAR(32),
  ADD COLUMN IF NOT EXISTS risk_tier VARCHAR(16),
  ADD COLUMN IF NOT EXISTS evidence_snapshot JSONB;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'autonomy_decisions_risk_tier_check'
       AND conrelid = 'autonomy_decisions'::regclass
  ) THEN
    ALTER TABLE autonomy_decisions
      ADD CONSTRAINT autonomy_decisions_risk_tier_check
      CHECK (risk_tier IS NULL OR risk_tier IN ('low', 'medium', 'high', 'critical'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'autonomy_decisions_evidence_snapshot_check'
       AND conrelid = 'autonomy_decisions'::regclass
  ) THEN
    ALTER TABLE autonomy_decisions
      ADD CONSTRAINT autonomy_decisions_evidence_snapshot_check
      CHECK (evidence_snapshot IS NULL OR jsonb_typeof(evidence_snapshot) = 'object');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS autonomy_rollout_cohorts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) NOT NULL UNIQUE,
  stage VARCHAR(24) NOT NULL CHECK (stage IN ('off', 'auto_approve', 'low_risk')),
  percentage NUMERIC(5,2) NOT NULL DEFAULT 0
    CHECK (percentage >= 0 AND percentage <= 100),
  rollout_epoch INTEGER NOT NULL DEFAULT 1 CHECK (rollout_epoch >= 1),
  position INTEGER NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_autonomy_rollout_cohorts_active
  ON autonomy_rollout_cohorts(active, position, created_at);

CREATE TABLE IF NOT EXISTS autonomy_rollout_cohort_projects (
  cohort_id UUID NOT NULL REFERENCES autonomy_rollout_cohorts(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  added_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (cohort_id, project_id)
);

CREATE INDEX IF NOT EXISTS idx_autonomy_rollout_cohort_projects_project
  ON autonomy_rollout_cohort_projects(project_id);

CREATE TABLE IF NOT EXISTS autonomy_rollout_pauses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope VARCHAR(16) NOT NULL CHECK (scope IN ('global', 'cohort', 'project')),
  project_id BIGINT,
  cohort_id UUID,
  trigger_code VARCHAR(64) NOT NULL,
  reason VARCHAR(1000) NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cleared_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  cleared_at TIMESTAMPTZ,
  CONSTRAINT autonomy_rollout_pauses_scope_target_check CHECK (
    (scope = 'global' AND project_id IS NULL AND cohort_id IS NULL)
    OR (scope = 'project' AND project_id IS NOT NULL AND cohort_id IS NULL)
    OR (scope = 'cohort' AND project_id IS NULL AND cohort_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_autonomy_pause_active_global
  ON autonomy_rollout_pauses(scope)
  WHERE active AND scope = 'global';
CREATE UNIQUE INDEX IF NOT EXISTS uq_autonomy_pause_active_project
  ON autonomy_rollout_pauses(project_id)
  WHERE active AND scope = 'project';
CREATE UNIQUE INDEX IF NOT EXISTS uq_autonomy_pause_active_cohort
  ON autonomy_rollout_pauses(cohort_id)
  WHERE active AND scope = 'cohort';
CREATE INDEX IF NOT EXISTS idx_autonomy_rollout_pauses_active
  ON autonomy_rollout_pauses(active, scope, created_at DESC);

-- Sample rows intentionally have no parent FKs: parent deletion must not
-- cascade into append-only review history or hit the transition guard.
CREATE TABLE IF NOT EXISTS autonomy_sample_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL,
  ticket_id BIGINT NOT NULL,
  decision_id UUID NOT NULL UNIQUE,
  policy_template VARCHAR(32) NOT NULL,
  risk_tier VARCHAR(16) NOT NULL CHECK (risk_tier IN ('low', 'medium', 'high', 'critical')),
  sample_rate_basis NUMERIC(5,2) NOT NULL
    CHECK (sample_rate_basis >= 0 AND sample_rate_basis <= 100),
  selection_hash CHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'vetoed', 'expired')),
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(evidence) = 'object'),
  selected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  reviewed_by BIGINT,
  reviewed_at TIMESTAMPTZ,
  resolution_note TEXT CHECK (
    resolution_note IS NULL OR char_length(resolution_note) <= 2000
  ),
  rollback_incident_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_autonomy_sample_reviews_project_status
  ON autonomy_sample_reviews(project_id, status, selected_at DESC);
CREATE INDEX IF NOT EXISTS idx_autonomy_sample_reviews_ticket
  ON autonomy_sample_reviews(ticket_id, selected_at DESC);
CREATE INDEX IF NOT EXISTS idx_autonomy_sample_reviews_pending_expiry
  ON autonomy_sample_reviews(expires_at) WHERE status = 'pending';

CREATE OR REPLACE FUNCTION autonomy_sample_reviews_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'autonomy_sample_reviews is append-only';
  END IF;
  IF NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.ticket_id IS DISTINCT FROM OLD.ticket_id
     OR NEW.decision_id IS DISTINCT FROM OLD.decision_id
     OR NEW.policy_template IS DISTINCT FROM OLD.policy_template
     OR NEW.risk_tier IS DISTINCT FROM OLD.risk_tier
     OR NEW.sample_rate_basis IS DISTINCT FROM OLD.sample_rate_basis
     OR NEW.selection_hash IS DISTINCT FROM OLD.selection_hash
     OR NEW.evidence IS DISTINCT FROM OLD.evidence
     OR NEW.selected_at IS DISTINCT FROM OLD.selected_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'autonomy_sample_reviews immutable fields cannot change';
  END IF;
  IF OLD.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'autonomy_sample_reviews is terminal';
  END IF;
  IF NEW.status IS NOT DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'autonomy_sample_reviews status must transition';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_autonomy_sample_reviews_guard ON autonomy_sample_reviews;
CREATE TRIGGER trg_autonomy_sample_reviews_guard
  BEFORE UPDATE OR DELETE ON autonomy_sample_reviews
  FOR EACH ROW EXECUTE FUNCTION autonomy_sample_reviews_guard();

-- Append-only autonomy audit stream (no FKs so parent deletion cannot cascade
-- into immutable rows). Retention is the only delete path and opts in locally.
CREATE TABLE IF NOT EXISTS autonomy_audit_events (
  id BIGSERIAL PRIMARY KEY,
  project_id BIGINT,
  event_type VARCHAR(60) NOT NULL,
  actor_type VARCHAR(16),
  actor_id TEXT,
  target_type VARCHAR(32),
  target_id TEXT,
  reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_autonomy_audit_events_project_created
  ON autonomy_audit_events(project_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_autonomy_audit_events_type_created
  ON autonomy_audit_events(event_type, created_at DESC);

CREATE OR REPLACE FUNCTION autonomy_audit_events_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
  END IF;
  IF TG_OP = 'DELETE'
     AND current_setting('autonomy.allow_audit_purge', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION '% rows may only be removed by retention', TG_TABLE_NAME;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_autonomy_audit_events_append_only ON autonomy_audit_events;
CREATE TRIGGER trg_autonomy_audit_events_append_only
  BEFORE UPDATE OR DELETE ON autonomy_audit_events
  FOR EACH ROW EXECUTE FUNCTION autonomy_audit_events_append_only();
