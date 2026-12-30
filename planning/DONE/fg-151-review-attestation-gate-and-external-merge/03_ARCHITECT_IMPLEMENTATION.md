# 03 — Implementation (fg-151)

## Plan

1. Add migration 090 + rollback and project policy/API/model support; add
   reviewer identity resolution/persistence — verify migration, project and
   review-attempt tests.
2. Implement `ReviewGateService` and expose `reviewGate` from mergeability —
   verify new reviewGate and mergeability tests.
3. Integrate the gate into `MergeService`, audit/result evidence, warn/off/
   enforce modes and existing merge/queue tests — verify mergeService/queue/
   route tests.
4. Reconcile externally merged reviews with `externalMerge`, persistent UI
   notice and review-gate display — verify backend/UI tests, typecheck/build.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/090_review_attestation_gate.sql` + rollback | CREATE | Project policy and review-attempt identity columns. |
| `backend/src/migrations/apply.js` | MODIFY | Register 090 after 089. |
| `backend/src/models/project.js`, `backend/src/services/ProjectService.js`, `backend/src/controllers/projectController.js`, `backend/src/validators/projects.js` | MODIFY | Review policy fields read/update/validate. |
| `backend/src/services/ReviewerIdentityService.js` | CREATE | Resolve server-observed reviewer identity/provider/model. |
| `backend/src/services/ReviewAttemptStore.js`, `backend/src/api/review.js`, `backend/src/validators/reviewAttempt.js` | MODIFY | Persist reviewer identity and optional `sessionId`. |
| `backend/src/services/ReviewGateService.js` | CREATE | Evaluate policy, attempts, sessions/models, finalization. |
| `backend/src/services/MergeabilityService.js`, `backend/src/services/MergeService.js`, `backend/src/controllers/gitController.js` | MODIFY | Gate evidence, enforce/warn/off, external-merge reconciliation/audit. |
| `frontend/src/api/git.ts`, `frontend/src/components/TicketMergeAction.vue`, `frontend/src/views/TicketDetail.vue` | MODIFY | Mergeability/reviewGate display and persistent external-merge notice. |
| Backend/frontend test files | CREATE/MODIFY | FR1–FR4/NFR1–NFR2 regression coverage. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/reviewAttestationMigration.test.js`, `projectReviewPolicy.test.js`, `reviewerIdentity.test.js` | Migration/rollback, policy validation/update, runtime-derived model, attempt identity persistence | `cd backend && npm test -- reviewAttestationMigration.test.js projectReviewPolicy.test.js reviewerIdentity.test.js` |
| FR2 | Backend unit | `backend/src/__tests__/reviewGateService.test.js`, `mergeabilityService.test.js` | Approved/missing/not-approved/human/same-session/model/second-pass states; off/warn/enforce; mergeability exposure | `cd backend && npm test -- reviewGateService.test.js mergeabilityService.test.js` |
| FR3 | Backend unit | `backend/src/__tests__/mergeService.test.js`, `mergeQueueService.test.js` | Enforce blocks 409 with no provider call; warn/off modes; approved merge audit/gate evidence; existing checks/queue preserved | `cd backend && npm test -- mergeService.test.js mergeQueueService.test.js` |
| FR4 | Backend + Frontend | `backend/src/__tests__/mergeService.test.js`, `frontend/src/__tests__/ticketMergeAction.test.ts`, `ticketDetail.test.js`, `git.test.js` | External/internal merge reconciliation/audit; persistent external notice; mergeability/reviewGate UI and error states | `cd backend && npm test -- mergeService.test.js` + `cd frontend && npm test -- --run ticketMergeAction.test.ts ticketDetail.test.js git.test.js` |
| NFR1 | Backend + Frontend | merge/route/gate/UI suites | Provider-neutral gate, no secrets in evidence/errors/UI, backend audit authority | `cd backend && npm test -- reviewGateService.test.js mergeService.test.js` + frontend tests |
| NFR2 | Full suites + migration | existing backend/frontend suites; migration rollback test | Rollback works; existing API gates/tests preserved; lint/typecheck/build pass | full backend/frontend `npm test` + lint/typecheck/build |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent implementation review | 4 blocking: API/queue rejected moved-head or stale-pinned external merges before reconciliation; ticket stayed non-done outside `human_approval`; notice/replay lost `externalMerge`; `/review/checks` lacked `reviewGate` | Fixed in `a648eb2e`: queue/API bypasses merge-only guards for merged reviews, `PhaseService.reconcileMerged` transitions internal external reconciliation and records prior phase, additive `external_merge` on `merge_queue`/`tickets` drives replay notice + fresh UI load, and `MergeService.checks` returns fail-safe `reviewGate`; regression tests added for each | Re-reviewed: 4 resolved; 1 residual stale-reconcile phase gate found |
| 1 | Re-review (same session) | 1 blocking: stale reconciliation only called MergeService for `human_approval`, leaving non-approval external merges unfinalized/misclassified | Fixed in `d7093b66`: `_reconcileEntry` calls `MergeService.merge` for every non-terminal provider-merged review and tests `ticketPhase=review` moved-head external path (`external_merge=true`, no warning); `dee403a7` clears the sticky marker on later internal merges | Re-reviewed: no blocking findings |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-18 | `a648eb2e` | Backend `npm test` 244 suites / 3422 tests; targeted gate/project/identity/store/merge/queue/phase/route tests 354 tests; backend lint 0 errors; migration 090 apply+rollback SQL transaction check; frontend `npm test -- --run` 82 files / 803 tests; typecheck/lint/build; planning checks | Implementation PR #599 in review; tests passed after review fixes |
| 2026-12-30 | `a78e2935` | Merge evidence: PR #599 merged as `a78e2935`; existing verification evidence above retained; no new test run recorded | Merged (PR #599); suite moved to `DONE/` and index labels reconciled |
