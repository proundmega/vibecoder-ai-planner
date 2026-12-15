-- Migration: 086_autonomy_allow_decision.sql
-- fg-139: add the explicit `allow` decision written when a canary merge
-- decision passes the final-diff re-score. Shadow keeps `would_merge`.

ALTER TABLE autonomy_decisions DROP CONSTRAINT IF EXISTS autonomy_decisions_decision_check;
ALTER TABLE autonomy_decisions ADD CONSTRAINT autonomy_decisions_decision_check
  CHECK (decision IN (
    'human', 'auto_approve', 'allow', 'would_merge', 'merged', 'downgraded', 'vetoed'
  ));
