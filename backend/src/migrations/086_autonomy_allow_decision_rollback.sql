-- Rollback: 086_autonomy_allow_decision.sql
-- Restores the fg-52 decision vocabulary. Any `allow` rows must be removed
-- or converted before this rollback runs.

ALTER TABLE autonomy_decisions DROP CONSTRAINT IF EXISTS autonomy_decisions_decision_check;
ALTER TABLE autonomy_decisions ADD CONSTRAINT autonomy_decisions_decision_check
  CHECK (decision IN (
    'human', 'auto_approve', 'would_merge', 'merged', 'downgraded', 'vetoed'
  ));
