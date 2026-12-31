# 03 — Implementation (fg-156)

## Plan

1. Add `AutonomyRiskService` deterministic classifier/templates with
   explainable reasons and baseline/unknown denial; tests
   `autonomyRiskTiers.test.js`.
2. Add additive migration/rollback + sampling selection/evidence packet/veto
   handoff and rollout cohort/pause triggers extending `fg-139`; tests
   `autonomyMigration.test.js`, `autonomyRollout.test.js`,
   `autonomySampling.test.js`.
3. Add `AutonomyMetricsService` + routes and `fg-153` attention/sample/project
   autonomy integrations; tests `autonomyMetrics.test.js`, frontend
   `autonomyAudit.test.ts`, `autonomySampling.test.ts`; run full suites,
   lint/typecheck/build, planning checks and shadow/rollout smoke.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/*_autonomy_samples_cohorts.sql` + rollback | CREATE | Additive sample-review/cohort/template metadata tables or columns and indexes. |
| `backend/src/migrations/apply.js` | MODIFY | Register additive migration after fg-139 migrations in array order. |
| `backend/src/services/AutonomyRiskService.js`, `AutonomyMetricsService.js`, `AutonomySamplingService.js` | CREATE | Deterministic tiers/templates, sample selection/veto handoff, rollout pause triggers and outcome metrics. |
| `backend/src/services/AutonomyPolicyService.js`, `AutonomyGateService.js`, `CanaryEvidenceService.js` | MODIFY | Template/cohort/pause integration without weakening fg-139 baseline. |
| `backend/src/api/autonomy.js`, `backend/src/api/v1/index.js`, `backend/src/controllers/*` | MODIFY/CREATE | Risk/template, cohort/pause, sample review and metrics routes/controllers; project-scoped auth. |
| `backend/src/services/PortfolioService.js` / `backend/src/api/portfolio.js` (`fg-153`) | MODIFY | Surface sample/exception items and autonomy health; no duplicate samples. |
| `frontend/src/api/autonomy.ts`, `frontend/src/components/ProjectAutonomyPanel.vue` | MODIFY | Risk template/explanation, sample review actions, pause/metrics status and rollout gating UI. |
| `frontend/src/components/PortfolioAttentionInbox.vue` (`fg-153`), `frontend/src/__tests__/autonomyAudit.test.ts`, `autonomySampling.test.ts` | MODIFY/CREATE | Sample cards/veto/confirm and metrics tests. |
| `backend/src/__tests__/autonomyRiskTiers.test.js`, `autonomyRollout.test.js`, `autonomySampling.test.js`, `autonomyMetrics.test.js`, `autonomyMigration.test.js` | CREATE | FR1–FR4/NFR1–NFR3 regression coverage. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/autonomyRiskTiers.test.js` | Tier boundaries/explanations, template mappings, unknown/high/baseline fail closed, authorization/default off | `cd backend && npm test -- autonomyRiskTiers.test.js` |
| FR2 | Backend unit + policy/gate | `backend/src/__tests__/autonomyRollout.test.js`, `backend/src/__tests__/autonomyPolicy.test.js`, `backend/src/__tests__/autonomyGate.test.js` | Cohort/percentage deterministic, three-key+evidence gating, pause/downgrade triggers, immediate kill/disable, audit | `cd backend && npm test -- autonomyRollout.test.js autonomyPolicy.test.js autonomyGate.test.js` |
| FR3 | Backend + Frontend | `backend/src/__tests__/autonomySampling.test.js`, `backend/src/__tests__/autonomyMigration.test.js`, `frontend/src/__tests__/autonomySampling.test.ts` | Deterministic/idempotent sample selection/rates/bounds, evidence packet token-free, confirm/veto auth/required rationale/audit/handoff, portal attention integration | `cd backend && npm test -- autonomySampling.test.js autonomyMigration.test.js` `cd frontend && npm test -- --run autonomySampling.test.ts` |
| FR4 | Backend + Frontend | `backend/src/__tests__/autonomyMetrics.test.js`, `frontend/src/__tests__/autonomyAudit.test.ts` | Seeded outcomes/rates/filters/dates/empty/bounds/authorization, calibration inputs and UI token-free rendering | `cd backend && npm test -- autonomyMetrics.test.js` `cd frontend && npm test -- --run autonomyAudit.test.ts` |
| NFR1 | Backend policy/gate regression | `backend/src/__tests__/autonomyRiskTiers.test.js`, `backend/src/__tests__/autonomyRollout.test.js`, `backend/src/__tests__/mergeService.test.js`, `backend/src/__tests__/reviewGateService.test.js` | Baseline immutable with permissive templates, missing/stale evidence denies, kill switch/actor/head/checks unchanged | `cd backend && npm test -- autonomyRiskTiers.test.js autonomyRollout.test.js mergeService.test.js reviewGateService.test.js` |
| NFR2 | Backend + Frontend audit/sentinel | `backend/src/__tests__/autonomySampling.test.js`, `backend/src/__tests__/autonomyMetrics.test.js`, `frontend/src/__tests__/autonomySampling.test.ts`, `frontend/src/__tests__/autonomyAudit.test.ts` | Append-only audit/sample transitions, hash determinism, cross-project denial, sentinel secrets/prompts absent from payload/DB/DOM | `cd backend && npm test -- autonomySampling.test.js autonomyMetrics.test.js` `cd frontend && npm test -- --run autonomySampling.test.ts autonomyAudit.test.ts` |
| NFR3 | Migration + full suites + build | `backend/src/__tests__/autonomyMigration.test.js`, `backend/src/__tests__/autonomyRiskTiers.test.js`, `backend/src/__tests__/autonomyRollout.test.js`, `backend/src/__tests__/autonomySampling.test.js`, `backend/src/__tests__/autonomyMetrics.test.js`, `frontend/src/__tests__/api-contract.test.ts` | Additive rollback safe; off/shadow/fg-139 compatibility; full suites/lint/typecheck/build and contract pass | `bash scripts/verify-local.sh` `cd frontend && npm test -- --run api-contract.test.ts` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent implementation review | 4 blocking: explicit cohort defaulted to 100% and allowlisted non-members; template maxRisk was never enforced; fg-153 attention/UI omitted the curated sample evidence packet; auto-merge samples omitted verification and could be created before queued merge completion with no merge SHA | Fixed in `b0dbbfd2`: explicit project-list cohorts default to membership-only (percentage 0, migration default fail closed); classifier denies risk > template maxRisk; attention feed curates bounded redacted evidence and the inbox renders it with owner/super_admin-scoped actions; sync auto-merge samples include verification, queued samples are created only at queue completion with merge SHA/verification; also tightened pause threshold overrides, resume D14/concurrency handling and null average approval time | Re-review found 2 remaining blocking findings |
| 1 | Independent re-review | 2 blocking: partial PUT could reset an explicit cohort to 100% and drop memberships; queued/reconciled auto-merge sample packets had null diff and no risk explanation reasons | Fixed in `b5e448f7`: partial cohort updates load existing cohort/memberships and preserve omitted percentage/projectIds; gate stores a bounded redacted `evidence_snapshot` on `autonomy_decisions` (additive migration 093 column/rollback) and the queue/reconcile sampling hook reuses snapshot diff/reasons; packet builder merges `risk.reasons`; malformed merge checks fail closed; frontend test structure corrected | Re-reviewed clean: all blocking findings resolved, 14 targeted backend suites/283 tests and 5 frontend files/74 tests passed; matrix 7/7 |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-18 | `a3f1c36d`, `b0dbbfd2`, `b5e448f7` | `bash scripts/verify-local.sh` passed with review fixes: backend 261 suites / 3587 tests with coverage, frontend 89 files / 841 tests with coverage, lint/typecheck/build, API contract, generated artifacts, planning checks, agent 1629 tests (10 skipped); `node planning/verify-matrix.js --suite fg-156 --timeout 900` 7/7 passed; migration 093 forward/rollback (including evidence_snapshot) verified in a rolled-back pilot PostgreSQL transaction | Implementation PR #606 in review; review-fix verification, matrix and migration forward/rollback check passed |
| 2026-12-30 | `9f17823e` | Merge evidence: PR #606 merged as `9f17823e`; existing verification evidence above retained; no new test run recorded | Merged (PR #606); suite moved to `DONE/` and index labels reconciled |
