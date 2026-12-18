-- Migration: 091_project_intake_proposals.sql
-- fg-154: bounded project intake proposals, proposal audit events and ticket
-- linkage columns. Additive only; proposal generation never creates tickets.

CREATE TABLE IF NOT EXISTS project_intake_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  idea TEXT NOT NULL CHECK (char_length(idea) BETWEEN 1 AND 10000),
  constraints JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(constraints) = 'object'),
  status VARCHAR(16) NOT NULL DEFAULT 'generating'
    CHECK (status IN ('generating', 'draft', 'failed', 'approved', 'rejected')),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  provider VARCHAR(64),
  model VARCHAR(200),
  items JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(items) = 'array'),
  generation_metadata JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(generation_metadata) = 'object'),
  created_ticket_ids JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(created_ticket_ids) = 'array'),
  approved_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  rejected_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT CHECK (
    rejection_reason IS NULL OR char_length(rejection_reason) <= 1000
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_project_intake_proposals_project_created
  ON project_intake_proposals(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_intake_proposals_project_status
  ON project_intake_proposals(project_id, status, created_at DESC);

-- Append-only proposal audit trail. Approval/rejection rows commit in the
-- same transaction as their proposal transition.
CREATE TABLE IF NOT EXISTS project_intake_events (
  id BIGSERIAL PRIMARY KEY,
  proposal_id UUID NOT NULL REFERENCES project_intake_proposals(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  actor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  event_type VARCHAR(32) NOT NULL
    CHECK (event_type IN (
      'proposal_created', 'generation_succeeded', 'generation_failed',
      'draft_updated', 'approved', 'rejected'
    )),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_project_intake_events_proposal_created
  ON project_intake_events(proposal_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_project_intake_events_project_created
  ON project_intake_events(project_id, created_at DESC);

CREATE OR REPLACE FUNCTION project_intake_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_project_intake_events_append_only
  ON project_intake_events;
CREATE TRIGGER trg_project_intake_events_append_only
  BEFORE UPDATE OR DELETE ON project_intake_events
  FOR EACH ROW EXECUTE FUNCTION project_intake_events_append_only();

ALTER TABLE tickets
  ADD COLUMN IF NOT EXISTS intake_proposal_id UUID
    REFERENCES project_intake_proposals(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS intake_item_index INTEGER
    CHECK (intake_item_index IS NULL OR intake_item_index >= 0);

CREATE INDEX IF NOT EXISTS idx_tickets_intake_proposal
  ON tickets(intake_proposal_id, intake_item_index)
  WHERE intake_proposal_id IS NOT NULL;
