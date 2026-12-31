# 03 — Implementation (fg-163)

## Plan

1. Extend policy validation/merge and persistence/audit tests — verify
   targeted Jest policy/route tests.
2. Enforce thresholds, additive required gates and `requireTests` in the gate
   and risk classification; add template-interaction and spec-round tests —
   verify targeted Jest gate/risk/spec tests.
3. Add override controls and changed-only payload in the project autonomy UI
   plus Vitest coverage — verify Vitest component test.
4. Reconcile fg-52 D10 and index docs; run planning and local verification.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/AutonomyPolicyService.js` | MODIFY | Remove deferred-field rejection; add bounded gate list normalization; keep audit/persistence. |
| `backend/src/validators/autonomy.js` | MODIFY | Add Joi validation for thresholds, quotas, `requireTests` and additive gates. |
| `backend/src/services/AutonomyGateService.js` | MODIFY | Honor `requireTests`/`require_tests=false`, require successful named `additionalRequiredGates`, and include optional Jenkins checks in named-gate matching without changing required-check CI aggregation. |
| `backend/src/services/AutonomyRiskService.js` | MODIFY | Honor `requireTests`/`require_tests=false` for missing test changes while keeping deleted tests blocking. |
| `backend/src/__tests__/autonomyPolicy.test.js` | MODIFY | FR1 merge/persist/audit/bounds tests. |
| `backend/src/__tests__/autonomyRoutes.test.js` | MODIFY | FR1 route acceptance and invalid-range rejection tests. |
| `backend/src/__tests__/autonomyGate.test.js` | MODIFY | FR2/NFR1 threshold, test-requirement, named-gate (including optional Jenkins green/failure/pending) and template-interaction tests. |
| `backend/src/__tests__/autonomyRiskTiers.test.js` | MODIFY | FR2/NFR1 risk-classification test for `requireTests` and deleted tests. |
| `backend/src/__tests__/autonomySpecAssessment.test.js` | MODIFY | FR1 project `maxReviewRounds` enforcement test. |
| `backend/src/__tests__/integration/autonomyPolicy.integration.test.js` | MODIFY | FR1 real-PostgreSQL persistence/audit integration test. |
| `frontend/src/api/autonomy.ts` | MODIFY | Extend `AutonomyPolicyUpdate` with override fields. |
| `frontend/src/components/ProjectAutonomyPanel.vue` | MODIFY | Load/edit override controls and send changed-only fields. |
| `frontend/src/__tests__/projectAutonomyPanel.test.ts` | MODIFY | FR3/NFR1 UI load/save/error tests. |
| `planning/fg-163-autonomy-policy-overrides/` | CREATE | Planning suite (00–03). |
| `planning/DONE/fg-52-spec-review-auto-merge/00_ARCHITECT_CHECKLIST.md` | MODIFY | Point D10 at fg-163 implementation. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index fg-163 status. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit/API | `backend/src/__tests__/autonomyPolicy.test.js`, `backend/src/__tests__/autonomyRoutes.test.js`, `backend/src/__tests__/autonomySpecAssessment.test.js` | Valid/out-of-range overrides, merge bounds/dedupe, persistence/audit snapshot, route validation, spec round limit override | `cd backend && npx jest --runInBand src/__tests__/autonomyPolicy.test.js src/__tests__/autonomyRoutes.test.js src/__tests__/autonomySpecAssessment.test.js` |
| FR2 | Backend unit | `backend/src/__tests__/autonomyGate.test.js`, `backend/src/__tests__/autonomyRiskTiers.test.js` | Threshold downgrades, additive named gates, requireTests behavior, deleted-test block | `cd backend && npx jest --runInBand src/__tests__/autonomyGate.test.js src/__tests__/autonomyRiskTiers.test.js` |
| FR3 | Frontend unit | `frontend/src/__tests__/projectAutonomyPanel.test.ts` | Load saved overrides, edit/save changed-only payload, API error display, existing tier/template controls | `cd frontend && npx vitest run src/__tests__/projectAutonomyPanel.test.ts` |
| NFR1 | Backend/frontend regression | `backend/src/__tests__/autonomyGate.test.js`, `backend/src/__tests__/autonomyRiskTiers.test.js`, `frontend/src/__tests__/projectAutonomyPanel.test.ts` | Template caps win over permissive overrides, required gates remain additive, deleted tests still block, existing panel flows stay green | `cd backend && npx jest --runInBand src/__tests__/autonomyGate.test.js src/__tests__/autonomyRiskTiers.test.js` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent read-only review at `c52f5fb0` | 1 blocking: optional Jenkins checks (`required:false`) were excluded from named-gate evidence, so `additionalRequiredGates` reported `required_gate_missing` even when green | Fixed in `f8734fde`: include the Jenkins check in the evidence list for named gates while keeping aggregate CI state conditional on `required`; added green/failure/pending optional-Jenkins regression tests and `require_tests` snake_case fallback | Fixed in `f8734fde`; merged in PR #647 (`0a45dd02`) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `258442e4` | `bash scripts/verify-local.sh` passed (backend 282 suites / 3800 tests, frontend 94 files / 905 tests, contract 42, agent 1722 tests with 10 skipped); `node planning/verify-matrix.js --suite fg-163` 4/4 passed; real-PG `autonomyPolicy.integration.test.js` + `autonomyMerge.test.js` 9/9 passed; generated API artifacts and planning checks passed | PR #647 in review; tests passed |
| 2026-12-30 | `f8734fde` | Review fix: `bash scripts/verify-local.sh` passed (backend 282 suites / 3801 tests, frontend 94 files / 905 tests, contract 42, agent 1722 tests with 10 skipped); `node planning/verify-matrix.js --suite fg-163` 4/4 passed; real-PG `autonomyPolicy.integration.test.js` + `autonomyMerge.test.js` 9/9 passed; generated API artifacts and planning checks passed | PR #647 review fix; tests passed |
| 2026-12-30 | `34bd165d` | Rebased on master after PR #646: `bash scripts/verify-local.sh` passed (backend 284 suites / 3830 tests, frontend 94 files / 905 tests, contract 42, agent 1740 tests with 10 skipped); `node planning/verify-matrix.js --suite fg-163` 4/4 passed; real-PG `autonomyPolicy.integration.test.js` + `autonomyMerge.test.js` 9/9 passed; generated API artifacts and planning checks passed | PR #647 ready for re-review |
| 2026-12-30 | `0a45dd02` | Merge evidence: PR #647 merged as `0a45dd02`; existing verification evidence above retained; no new test run recorded | Merged (PR #647); suite moved to `DONE/` and index labels reconciled |
