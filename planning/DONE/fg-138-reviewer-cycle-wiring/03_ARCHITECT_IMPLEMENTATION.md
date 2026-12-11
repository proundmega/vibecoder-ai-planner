# 03 — Implementation (fg-138)

> **Owns:** work order, per-file changes, verification matrix, results.
> **Not here:** design rationale (`02`), requirements (`01`), status (`00`).

## Plan

Ordered slices. Slice 1 ships in the first PR; each later slice is an
independently verifiable PR on top.

1. **Phase safety** — phase filter on the ticket list, `PhaseService.reconcileToReview`
   and `POST /tickets/:id/phases/reconcile`. Verify: service and route tests.
2. **Attempt surface** — start/reuse, complete, fail and read review attempts
   with findings. Verify: route/service tests and the real-PG store test.
3. **Agent cycle** — `ReviewWorker`, API client methods, mode selection in
   `AgentApp`, workspace/publish/phase wiring. Verify: worker tests with a fake
   API and fake harness.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/models/ticket.js` | MODIFY | `findByStatus` accepts an optional phase and filters in SQL. |
| `backend/src/services/TicketService.js` | MODIFY | Forward the phase parameter. |
| `backend/src/controllers/ticketController.js` | MODIFY | Read `req.query.phase` for status listings. |
| `backend/src/validators/statusFilter.js` | MODIFY | Accept and validate the `phase` query. |
| `backend/src/services/PhaseService.js` | MODIFY | `RECONCILABLE_TO_REVIEW` and transactional `reconcileToReview`. |
| `backend/src/api/tickets.js` | MODIFY | `POST /:ticketId/phases/reconcile` with actor derivation and OpenAPI. |
| `backend/src/__tests__/reviewPhaseReconcile.test.js` | CREATE | Route tests for reconcile and the phase filter. |
| `backend/src/__tests__/phaseService.test.js` | MODIFY | Service tests for `reconcileToReview`. |
| `backend/src/__tests__/persistence-layer.test.js` | MODIFY | New phase parameter in the `findByStatus` expectation. |
| `backend/src/api/openapi-generated.json` | MODIFY | Regenerated from JSDoc. |
| `frontend/src/api/generated/services/TicketsService.ts` | MODIFY | Regenerated client for the reconcile operation. |
| `backend/src/api/review.js` | MODIFY (slice 2) | Attempt start/complete/fail/read routes with ticket scoping, OpenAPI JSDoc and body validation. |
| `backend/src/validators/reviewAttempt.js` | CREATE (slice 2) | Joi schemas for start/complete/fail payloads. |
| `backend/src/validators/pathParams.js` | MODIFY (slice 2) | `attemptId` UUID path parameter. |
| `backend/src/services/ReviewAttemptStore.js` | MODIFY (slice 2) | Reuse an open started attempt for the same ticket/SHA; `begin` serialises the check/insert. |
| `backend/src/__tests__/reviewAttemptRoutes.test.js` | CREATE (slice 2) | Attempt lifecycle, idempotency and ticket scoping. |
| `backend/src/__tests__/reviewStores.test.js` | MODIFY (slice 2) | `findOpen` retry lookup; atomic `begin` paths. |
| `backend/src/__tests__/integration/reviewStores.integration.test.js` | MODIFY (slice 2) | Real-PG open/completed lookup; two-connection begin/complete race. |
| `agent/src/main/java/.../ReviewWorker.java` | CREATE (slice 3) | Cycle wiring: list, mergeability, reconcile, attempt, clone, review, publish, complete, phase decision. |
| `agent/src/main/java/.../service/ApiService.java` | MODIFY (slice 3) | Phase, mergeability, approve, attempt and request-changes calls; adds the phase-scoped list without changing the legacy status-only list. |
| `agent/src/main/java/.../service/ReviewProcessor.java` | MODIFY (slice 3) | Shadow mode suppresses the status write; an opt-in phase-scoped list for the shadow comparison. |
| `agent/src/main/java/.../harness/GitHubReviewService.java` | MODIFY (slice 3) | Optional author for GitHub App tokens; marker/SHA adoption. |
| `backend/src/services/MergeabilityService.js` | MODIFY (slice 3) | Return `headRef` for the exact review branch. |
| `backend/src/api/review.js` | MODIFY (slice 3) | Reviewer-owned approve route; agents must bind the completed approve attempt. |
| `agent/src/main/java/com/vibecode/agent/AgentApp.java` | MODIFY (slice 3) | Select legacy vs harness reviewer from `ReviewMode`; one helper rebuilds both on a provider refresh. |
| `agent/src/test/java/.../ReviewWorkerTest.java` | CREATE (slice 3) | Fake API/harness cycle tests (17). |
| `agent/src/test/java/.../ReviewProcessorTest.java` | MODIFY (slice 3) | Legacy shadow suppresses the status write; phase-scoped listing. |
| `agent/src/test/java/.../AgentAppWiringTest.java` | MODIFY (slice 3) | Mode selection per `ReviewMode`. |
| `agent/src/test/java/.../AgentAppReviewRefreshTest.java` | CREATE (slice 3) | Provider rotation keeps shadow flags and rebuilds the harness. |
| `planning/fg-138-reviewer-cycle-wiring/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/reviewPhaseReconcile.test.js` | forwards status+phase; rejects an unknown phase; model emits `phase = $3` | `cd backend && npm test` |
| FR2 | Backend unit | `backend/src/__tests__/phaseService.test.js`, `reviewPhaseReconcile.test.js` | draft→review, idempotent, non-review status, approval/terminal phase, agent/human actor | `cd backend && npm test` |
| FR3 | Backend unit | `backend/src/__tests__/reviewAttemptRoutes.test.js`, `integration/reviewStores.integration.test.js` | atomic start/reuse, completed lookup, one-transaction complete+findings, fail, ticket scoping, real-PG begin/complete race | `cd backend && npm test`; `npm run test:integration` |
| FR4 | Agent unit | `agent/src/test/java/.../ReviewWorkerTest.java`, `ReviewModeTest.java` | legacy/opencode selection, legacy shadow suppresses writes | `cd agent && mvn -o test` |
| FR5 | Agent unit | `agent/src/test/java/.../ReviewWorkerTest.java` | phase-scoped list, clone at head, verify then publish, marker body | `cd agent && mvn -o test` |
| FR6 | Agent + backend unit | `agent/src/test/java/.../ReviewWorkerTest.java`, `backend/src/__tests__/reviewApproveRoute.test.js` | approve→human_approval with the completing attempt, request_changes handoff, comment/failure stays review, never done, agent approval without an attempt rejected | `cd agent && mvn -o test`; `cd backend && npm test` |
| FR7 | Agent unit | `agent/src/test/java/.../ReviewWorkerTest.java`, `ReviewTicketProcessorTest.java` | missing PR/head, mergeability skip, head moved, publish failure write no completion | `cd agent && mvn -o test` |
| NFR1 | Agent | full agent suite | legacy tests unchanged; harness not constructed in legacy mode | `cd agent && mvn -o test` |
| NFR2 | Agent unit | `ReviewWorkerTest.java` | redacted reasons and bodies | `cd agent && mvn -o test` |
| NFR3 | Agent unit | `ReviewWorkerTest.java` | no commit/push/merge/publish after a review | `cd agent && mvn -o test` |
| NFR4 | Contract | `frontend/src/__tests__/api-contract.test.ts` | generated spec and client match the route | `cd frontend && npm test -- --run api-contract` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; slice 1 self-check of the status/phase guards and actor derivation. | — | — |
| 1 | reviewer | Attempt start/completion races could create two open attempts or overwrite the winner's findings; an agent could approve without binding the review attempt. | Fixed in #530 (advisory-locked `begin`/`complete`, one-transaction findings+completion, real-PG two-connection race test) and #531 (agent approvals require the completing attempt; the worker threads it). Removing either lock or binding fails the new tests. | approved; final heads `d3076962` (PR-530 #3) and `6c9b05d8` (PR-531 #3); merged `cf145afb`/`8331217d` |
| 2 | reviewer | None blocking. Non-blocking: the approve route's OpenAPI JSDoc omits the new agent-only 400. | Recorded as D8. | approved; merged tree `8331217d` (backend 3117, agent 1400, planning 0 warnings) |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-11 | `379be890` | Backend 3089/214; frontend 748/75; typecheck; planning + claim checks | Phase filter + idempotent reconcile endpoint; agent and human actors derived from the credential; approval/terminal phases rejected. |
| 2026-12-11 | `7cffc2b3` (Jenkins #1, #2) | Jenkins PR-526 both SUCCESS | Slice 1 pipeline evidence at the final code head; later heads are docs-only. |
| 2026-12-11 | slice 2 | Backend 3103/215; frontend 748/75; typecheck; planning + claim checks | Attempt start/reuse, complete with findings, fail and read; ticket-scoped and idempotent; `findOpen` retry lookup. |
| 2026-12-11 | slice 3 | Backend 3111/216; agent 1400; frontend 748/75; typecheck; planning + claim checks | `ReviewWorker` cycle, `ReviewMode` selection, legacy shadow, reviewer approve route, `headRef`, GitHub App author fallback. |
| 2026-12-11 | rebased `#528` | Backend 3111; agent 1400; frontend 748/75 | Provider refresh rebuilds both reviewers (shadow stays write-free, harness gets the new key/model); approve validates an explicit attempt; one harness HOME per worker. |
| 2026-12-11 | `85180f46` | Backend route/service tests; generated spec/client | `phase` is documented in OpenAPI, requires `status`, and validation shares the canonical `TICKET_PHASES` with `PhaseService`. |
| 2026-12-11 | attempt-atomicity follow-up | Backend unit + real-PG store test | Atomic `begin` and completion on the same advisory lock (advisory→row order), one-transaction findings+completion, two-connection real-PG race test; read/mutation permission and failed→completed recovery documented. |
| 2026-12-11 | approve-binding follow-up | Backend route tests; agent processor tests | Agent approvals require an attempt bound to the ticket; the worker passes the completing attempt id through the reconciler. |
| 2026-12-11 | `d3076962` (PR-530 #3) | Backend unit + real-PG store test | Final PR-530 head; Jenkins #3 SUCCESS; atomic begin/completion, one-transaction findings; the race test fails without the begin advisory lock. |
| 2026-12-11 | `6c9b05d8` (PR-531 #3) | Backend route tests; agent 1400 | Final PR-531 head rebased on `cf145afb`; Jenkins #3 SUCCESS; agent approvals bound to the completed attempt. |
| 2026-12-11 | `8331217d` (merged tree) | Backend 3117/216; agent 1400; frontend 748/75; planning 8/8, 0 claims; generated current | Merged #530 (`cf145afb`) and #531 (`8331217d`); closes fg-31 D5 and fg-137 D1; D1-D8 deferred. |
| 2026-12-11 | `208cf079` | OpenAPI contract 42/42; typecheck | D8: the approve route 400 (agent without `attempt_id`) and the attempt-binding 409 are in the spec and client. |
| 2026-12-11 | `9b47baec` (merged #534) | OpenAPI contract 42/42; generated API current | D8 closed: the approve route 400 and the attempt-binding 409 are in the spec and client. |
