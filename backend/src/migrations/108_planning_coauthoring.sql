-- Migration: 108_planning_coauthoring.sql
-- fg-182: bounded planning co-authoring storage for fg-154 D1 (roadmap
-- refinement turns) and fg-45 D1 (AI-assisted planning draft previews).
-- Additive only; refinement proposals and drafts never create tickets and
-- never write ticket_planning until a human explicitly applies them.

CREATE TABLE IF NOT EXISTS project_intake_refinements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id UUID NOT NULL REFERENCES project_intake_proposals(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  turn_number INTEGER NOT NULL CHECK (turn_number >= 1),
  base_revision INTEGER NOT NULL CHECK (base_revision >= 0),
  feedback TEXT NOT NULL CHECK (char_length(feedback) BETWEEN 1 AND 4000),
  status VARCHAR(16) NOT NULL DEFAULT 'generating'
    CHECK (status IN ('generating', 'proposed', 'applied', 'discarded', 'failed')),
  summary TEXT CHECK (summary IS NULL OR char_length(summary) <= 1000),
  critique JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(critique) = 'object'),
  proposed_items JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(proposed_items) = 'array'),
  diff JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(diff) = 'object'),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object'),
  provider VARCHAR(64),
  model VARCHAR(200),
  failure_code VARCHAR(64),
  failure_message TEXT CHECK (
    failure_message IS NULL OR char_length(failure_message) <= 1000
  ),
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  applied_at TIMESTAMPTZ,
  applied_revision INTEGER CHECK (applied_revision IS NULL OR applied_revision >= 0),
  discarded_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  discarded_at TIMESTAMPTZ,
  CONSTRAINT uq_project_intake_refinements_turn UNIQUE (proposal_id, turn_number)
);

CREATE INDEX IF NOT EXISTS idx_project_intake_refinements_proposal_turn
  ON project_intake_refinements(proposal_id, turn_number DESC);
CREATE INDEX IF NOT EXISTS idx_project_intake_refinements_project_created
  ON project_intake_refinements(project_id, created_at DESC);

-- Append-only refinement audit trail.
CREATE TABLE IF NOT EXISTS project_intake_refinement_events (
  id BIGSERIAL PRIMARY KEY,
  proposal_id UUID NOT NULL REFERENCES project_intake_proposals(id) ON DELETE CASCADE,
  refinement_id UUID REFERENCES project_intake_refinements(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  actor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  event_type VARCHAR(32) NOT NULL
    CHECK (event_type IN (
      'refinement_requested', 'refinement_suggested', 'refinement_failed',
      'revision_applied', 'revision_discarded'
    )),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_project_intake_refinement_events_proposal_created
  ON project_intake_refinement_events(proposal_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_project_intake_refinement_events_project_created
  ON project_intake_refinement_events(project_id, created_at DESC);

CREATE OR REPLACE FUNCTION project_intake_refinement_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_project_intake_refinement_events_append_only
  ON project_intake_refinement_events;
CREATE TRIGGER trg_project_intake_refinement_events_append_only
  BEFORE UPDATE OR DELETE ON project_intake_refinement_events
  FOR EACH ROW EXECUTE FUNCTION project_intake_refinement_events_append_only();

-- AI-assisted planning drafts. A draft is a preview until a human explicitly
-- applies it to ticket_planning through the apply route.
CREATE TABLE IF NOT EXISTS ticket_planning_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  file_key VARCHAR(100) NOT NULL CHECK (char_length(file_key) BETWEEN 1 AND 100),
  template_name VARCHAR(100) CHECK (
    template_name IS NULL OR char_length(template_name) <= 100
  ),
  base_version INTEGER CHECK (base_version IS NULL OR base_version >= 1),
  base_content_hash VARCHAR(64),
  content TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 50000),
  diff JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(diff) = 'object'),
  status VARCHAR(16) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'applied', 'discarded')),
  provider VARCHAR(64),
  model VARCHAR(200),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object'),
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  applied_at TIMESTAMPTZ,
  applied_file_version INTEGER CHECK (
    applied_file_version IS NULL OR applied_file_version >= 1
  ),
  discarded_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ticket_planning_drafts_ticket_created
  ON ticket_planning_drafts(ticket_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ticket_planning_drafts_project_created
  ON ticket_planning_drafts(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ticket_planning_drafts_ticket_file
  ON ticket_planning_drafts(ticket_id, file_key, created_at DESC);
