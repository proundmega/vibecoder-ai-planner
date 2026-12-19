-- Migration: 094_autonomy_merge_quota_reservations.sql
-- fg-139 D3: atomic per-project daily auto-merge cap reservations. Additive
-- only; a reservation is created under the per-project quota advisory lock and
-- counts while its queue entry is active or merged without a merged decision;
-- unlinked reservations remain fail-closed for the current day.

CREATE TABLE IF NOT EXISTS autonomy_merge_quota_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  decision_id UUID NOT NULL UNIQUE,
  queue_id UUID REFERENCES merge_queue(id) ON DELETE CASCADE,
  reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  linked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_autonomy_merge_quota_project_reserved
  ON autonomy_merge_quota_reservations(project_id, reserved_at DESC);
CREATE INDEX IF NOT EXISTS idx_autonomy_merge_quota_queue
  ON autonomy_merge_quota_reservations(queue_id)
  WHERE queue_id IS NOT NULL;
