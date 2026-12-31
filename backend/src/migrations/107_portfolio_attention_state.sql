-- Migration: 107_portfolio_attention_state.sql
-- fg-181: per-user presentation state for portfolio attention items and
-- bounded per-user saved attention views. Presentation only: this table never
-- authorizes or records approval/question/action outcomes.

CREATE TABLE IF NOT EXISTS portfolio_attention_states (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  attention_id VARCHAR(200) NOT NULL CHECK (char_length(attention_id) BETWEEN 1 AND 200),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  item_type VARCHAR(64) NOT NULL CHECK (char_length(item_type) BETWEEN 1 AND 64),
  state VARCHAR(16) NOT NULL DEFAULT 'unread'
    CHECK (state IN ('unread', 'read', 'dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, attention_id)
);

CREATE INDEX IF NOT EXISTS idx_portfolio_attention_states_user_project_state
  ON portfolio_attention_states (user_id, project_id, state);
CREATE INDEX IF NOT EXISTS idx_portfolio_attention_states_user_updated
  ON portfolio_attention_states (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS portfolio_saved_views (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(60) NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  filters JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, name)
);

CREATE INDEX IF NOT EXISTS idx_portfolio_saved_views_user_updated
  ON portfolio_saved_views (user_id, updated_at DESC);
