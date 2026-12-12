-- Migration: 084_autonomy_policy.sql
-- fg-52 core: structured spec reviews, effort/risk/confidence assessments,
-- per-project autonomy policy, global control, decisions and append-only
-- policy changes. Additive only; the default project tier is `off`.

CREATE TABLE IF NOT EXISTS ticket_spec_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  spec_revision TEXT NOT NULL,
  round INT NOT NULL DEFAULT 0 CHECK (round >= 0),
  verdict VARCHAR(16) NOT NULL CHECK (verdict IN ('approve', 'request_changes')),
  findings JSONB NOT NULL DEFAULT '[]'::jsonb,
  reviewer_agent TEXT,
  reviewer_model TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ticket_spec_reviews_ticket
  ON ticket_spec_reviews(ticket_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ticket_spec_reviews_revision
  ON ticket_spec_reviews(ticket_id, spec_revision, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ticket_spec_reviews_revision_round
  ON ticket_spec_reviews(ticket_id, spec_revision, round);

CREATE TABLE IF NOT EXISTS ticket_assessments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  spec_revision TEXT NOT NULL,
  effort SMALLINT NOT NULL CHECK (effort BETWEEN 0 AND 100),
  risk SMALLINT NOT NULL CHECK (risk BETWEEN 0 AND 100),
  confidence NUMERIC(3,2) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  band VARCHAR(16) NOT NULL CHECK (band IN ('low', 'medium', 'high')),
  signals JSONB NOT NULL DEFAULT '{}'::jsonb,
  missing_info TEXT[] NOT NULL DEFAULT '{}',
  rationale TEXT NOT NULL,
  estimator_agent TEXT,
  estimator_model TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ticket_assessments_ticket
  ON ticket_assessments(ticket_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ticket_assessments_revision
  ON ticket_assessments(ticket_id, spec_revision, created_at DESC);

CREATE TABLE IF NOT EXISTS project_autonomy_policies (
  project_id BIGINT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  mode VARCHAR(24) NOT NULL DEFAULT 'off'
    CHECK (mode IN ('off', 'auto_approve', 'shadow', 'auto_merge_low_risk')),
  max_effort SMALLINT NOT NULL DEFAULT 30 CHECK (max_effort BETWEEN 0 AND 100),
  max_risk SMALLINT NOT NULL DEFAULT 20 CHECK (max_risk BETWEEN 0 AND 100),
  min_confidence NUMERIC(3,2) NOT NULL DEFAULT 0.80 CHECK (min_confidence BETWEEN 0 AND 1),
  additional_deny_paths TEXT[] NOT NULL DEFAULT '{}',
  additional_required_gates TEXT[] NOT NULL DEFAULT '{}',
  max_review_rounds INT NOT NULL DEFAULT 3 CHECK (max_review_rounds BETWEEN 0 AND 20),
  max_auto_merges_per_day INT NOT NULL DEFAULT 5 CHECK (max_auto_merges_per_day BETWEEN 0 AND 1000),
  require_tests BOOLEAN NOT NULL DEFAULT TRUE,
  max_files INT NOT NULL DEFAULT 10 CHECK (max_files BETWEEN 1 AND 1000),
  max_changed_lines INT NOT NULL DEFAULT 400 CHECK (max_changed_lines BETWEEN 1 AND 100000),
  kill_switch BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS autonomy_global_control (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  kill_switch BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO autonomy_global_control (id, kill_switch)
VALUES (TRUE, FALSE)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS autonomy_decisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  assessment_id UUID REFERENCES ticket_assessments(id) ON DELETE SET NULL,
  mode VARCHAR(24) NOT NULL
    CHECK (mode IN ('off', 'auto_approve', 'shadow', 'auto_merge_low_risk')),
  decision VARCHAR(24) NOT NULL
    CHECK (decision IN ('human', 'auto_approve', 'would_merge', 'merged', 'downgraded', 'vetoed')),
  reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
  actor_type VARCHAR(16) NOT NULL CHECK (actor_type IN ('system', 'agent', 'human')),
  actor_id TEXT,
  reviewed_sha TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_autonomy_decisions_ticket
  ON autonomy_decisions(ticket_id, created_at DESC);

CREATE TABLE IF NOT EXISTS autonomy_policy_changes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope VARCHAR(16) NOT NULL CHECK (scope IN ('project', 'global')),
  project_id BIGINT,
  project_name TEXT NOT NULL,
  actor_type VARCHAR(16) NOT NULL CHECK (actor_type IN ('system', 'agent', 'human')),
  actor_id TEXT,
  previous_policy JSONB,
  new_policy JSONB NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT autonomy_policy_changes_scope_target_check CHECK (
    (scope = 'global' AND project_id IS NULL AND project_name = 'platform')
    OR (scope = 'project' AND project_id IS NOT NULL AND project_name <> '')
  )
);

CREATE INDEX IF NOT EXISTS idx_autonomy_policy_changes_scope
  ON autonomy_policy_changes(scope, project_id, created_at DESC);
