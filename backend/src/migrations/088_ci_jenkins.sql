-- Migration: 088_ci_jenkins.sql
-- fg-140: project-scoped Jenkins CI config, build tracking, audit events and
-- webhook delivery replay protection. Additive only.

CREATE TABLE IF NOT EXISTS project_ci_configs (
  project_id BIGINT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  provider VARCHAR(24) NOT NULL DEFAULT 'jenkins'
    CHECK (provider IN ('jenkins')),
  base_url TEXT NOT NULL CHECK (length(trim(base_url)) > 0),
  username TEXT NOT NULL CHECK (length(trim(username)) > 0),
  api_token_encrypted TEXT NOT NULL,
  webhook_secret_encrypted TEXT,
  webhook_secret_created_at TIMESTAMPTZ,
  allowed_jobs TEXT[] NOT NULL
    CHECK (cardinality(allowed_jobs) > 0),
  default_job TEXT NOT NULL CHECK (length(trim(default_job)) > 0),
  check_name TEXT NOT NULL DEFAULT 'jenkins'
    CHECK (length(trim(check_name)) > 0),
  required_check BOOLEAN NOT NULL DEFAULT TRUE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ci_builds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  provider VARCHAR(24) NOT NULL DEFAULT 'jenkins'
    CHECK (provider IN ('jenkins')),
  job_path TEXT NOT NULL CHECK (length(trim(job_path)) > 0),
  check_name TEXT NOT NULL CHECK (length(trim(check_name)) > 0),
  head_sha TEXT NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  ref_name TEXT,
  idempotency_key TEXT NOT NULL CHECK (length(trim(idempotency_key)) > 0),
  queue_id BIGINT,
  build_number BIGINT,
  build_url TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'success', 'failure', 'unstable', 'aborted', 'error')),
  error_code VARCHAR(64),
  error_message TEXT,
  triggered_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  triggered_by_runtime_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  last_polled_at TIMESTAMPTZ,
  UNIQUE (project_id, idempotency_key)
);

CREATE UNIQUE INDEX IF NOT EXISTS ci_builds_one_active_head
  ON ci_builds(project_id, job_path, head_sha)
  WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS ci_builds_ticket_created
  ON ci_builds(ticket_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ci_builds_reconcile
  ON ci_builds(status, last_polled_at)
  WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS ci_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT REFERENCES tickets(id) ON DELETE SET NULL,
  build_id UUID REFERENCES ci_builds(id) ON DELETE SET NULL,
  event_type VARCHAR(48) NOT NULL CHECK (length(trim(event_type)) > 0),
  actor_type VARCHAR(16) NOT NULL CHECK (actor_type IN ('system', 'human', 'agent')),
  actor_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ci_audit_events_project_created
  ON ci_audit_events(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ci_audit_events_ticket_created
  ON ci_audit_events(ticket_id, created_at DESC)
  WHERE ticket_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ci_audit_events_build_created
  ON ci_audit_events(build_id, created_at DESC)
  WHERE build_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS ci_webhook_deliveries (
  id BIGSERIAL PRIMARY KEY,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  delivery_id TEXT NOT NULL CHECK (length(trim(delivery_id)) > 0),
  job_path TEXT,
  build_number BIGINT,
  head_sha TEXT,
  build_id UUID REFERENCES ci_builds(id) ON DELETE SET NULL,
  ticket_id BIGINT REFERENCES tickets(id) ON DELETE SET NULL,
  payload_sha256 CHAR(64) NOT NULL,
  outcome VARCHAR(16) NOT NULL DEFAULT 'received'
    CHECK (outcome IN ('received', 'applied', 'ignored', 'unmatched', 'failed')),
  error_code TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  CONSTRAINT ci_webhook_delivery_unique UNIQUE (project_id, delivery_id)
);
CREATE INDEX IF NOT EXISTS ci_webhook_deliveries_project_received
  ON ci_webhook_deliveries(project_id, received_at DESC);
