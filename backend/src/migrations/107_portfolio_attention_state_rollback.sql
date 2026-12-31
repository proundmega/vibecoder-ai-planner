-- Rollback: 107_portfolio_attention_state_rollback.sql
-- Removes only the portfolio attention presentation-state tables and indexes.

DROP INDEX IF EXISTS idx_portfolio_saved_views_user_updated;
DROP TABLE IF EXISTS portfolio_saved_views;

DROP INDEX IF EXISTS idx_portfolio_attention_states_user_updated;
DROP INDEX IF EXISTS idx_portfolio_attention_states_user_project_state;
DROP TABLE IF EXISTS portfolio_attention_states;
