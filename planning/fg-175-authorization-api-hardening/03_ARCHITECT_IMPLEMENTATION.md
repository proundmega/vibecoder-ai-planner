# 03 — Implementation (fg-175)

## Plan

1. Enforce project/ticket read authorization in services, model SQL and
   controllers; add service/route/model tests — verify targeted Jest tests.
2. Gate `run=false` second-pass decisions in service, route, OpenAPI/client and
   agent consumer; add service/route/agent tests — verify backend + agent tests.
3. Add bounded batch readiness projection and wire `findBacklog`; add parity,
   ordering, query-count and custom-template tests — verify targeted Jest tests.
4. Reconcile fg-45/fg-47 deferred registers and indexes; run planning checks,
   matrix and local verification.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/ProjectAccessService.js` | MODIFY | Add loaded-project membership/access assertion; owner/member/super_admin, fail closed. |
| `backend/src/services/ProjectService.js` | MODIFY | `getOne` enforces project access; membership read accepts actor. |
| `backend/src/models/ticket.js` | MODIFY | SQL owner/member/super_admin predicate on project ticket reads (including `findByStatus`); explicit scheduler backlog query; explicit write-policy dependency graph query. |
| `backend/src/services/TicketService.js` | MODIFY | Authorize findByProject/findArchived/findByStatus/findBacklog/getOne (with ticket-owner self-detail read exception); batch readiness call; write-policy dependency graph query. |
| `backend/src/controllers/projectController.js` | MODIFY | Pass caller role to project/ticket reads; memberships authorized via service actor; status actor. |
| `backend/src/controllers/ticketController.js` | MODIFY | Pass caller role/actor to ticket reads, detail and backlog. |
| `backend/src/services/SecondReviewService.js` | MODIFY | Null pass identity/second/prior findings when decision is not selected. |
| `backend/src/api/review.js` | MODIFY | Explicit skipped response shape and OpenAPI description. |
| `backend/src/api/openapi-generated.json` | MODIFY | Regenerated spec description. |
| `frontend/src/api/generated/services/TicketsService.ts` | MODIFY | Regenerated client comment. |
| `agent/src/main/java/com/vibecode/agent/service/ApiService.java` | MODIFY | Gate flattened pass/caps/second/previousFindings on `decision.run`. |
| `backend/src/services/TicketReadinessService.js` | MODIFY | Batch `loadContexts`, `filterReadyForExecution`, custom-template row helper; single check delegates. |
| `backend/src/__tests__/projectReadAuthorization.test.js` | CREATE | Service authorization owner/member/super_admin/outsider/missing identity. |
| `backend/src/__tests__/projectReadAuthRoute.test.js` | CREATE | Route 200/403/404 coverage for project and ticket reads. |
| `backend/src/__tests__/ticketUpdateDependencyAuth.test.js` | CREATE | Regression: permitted non-member write roles still detect circular dependencies through the write-policy graph query. |
| `backend/src/__tests__/integration/projectReadAuthorization.integration.test.js` | CREATE | Real-PG SQL predicate/role combination and non-member write cycle detection. |
| `backend/src/__tests__/ticketReadinessProjection.test.js` | CREATE | Parity, ordering, grandfather/waiver, query-count and custom-template tests. |
| `backend/src/__tests__/persistence-layer.test.js` | MODIFY | Model SQL authorization predicate assertions. |
| `backend/src/__tests__/secondReviewService.test.js` | MODIFY | No-run decision hides pass/second/prior findings. |
| `backend/src/__tests__/secondPassRoute.test.js` | MODIFY | Explicit skipped response and leaked-data gating. |
| `backend/src/__tests__/ticketReadinessBacklog.test.js` | MODIFY | Backlog uses batch projection once; ordering preserved. |
| Existing backend test fixtures | MODIFY | Update expected role/actor args and realistic owner/JWT mocks. |
| `agent/src/test/java/.../ApiServiceHarnessTest.java` | MODIFY | Run=false client gating test. |
| `agent/src/test/java/.../ReviewWorkerTest.java` | MODIFY | No-run decision ignores completed second attempt. |
| `planning/fg-175-authorization-api-hardening/` | CREATE | Planning suite 00–03. |
| `planning/DONE/fg-45-ticket-quality-gates/00_ARCHITECT_CHECKLIST.md` | MODIFY | Mark D4/D9 in review via fg-175 (close on merge). |
| `planning/DONE/fg-47-independent-review-pass/00_ARCHITECT_CHECKLIST.md` | MODIFY | Mark D11 in review via fg-175 (close on merge). |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index fg-175 status and deferred notes. |

## Dependencies

- `ProjectAccessService` (fg-45), `SecondReviewService`/`ReviewWorker` (fg-47),
  readiness evaluator (fg-45).
- No downstream implementation dependency; fg-46 may reuse projection (`00` D1).

## Migration notes

- None. No SQL migration or rollback file is required.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit/route/model | `backend/src/__tests__/projectReadAuthorization.test.js`, `backend/src/__tests__/projectReadAuthRoute.test.js`, `backend/src/__tests__/persistence-layer.test.js`, `backend/src/__tests__/ticketUpdateDependencyAuth.test.js` | Owner/member/super_admin positives; ticket-owner non-member detail 200; outsider 403; 404; archived/status/backlog; SQL predicate; non-member write cycle detection | `cd backend && npx jest --runInBand src/__tests__/projectReadAuthorization.test.js src/__tests__/projectReadAuthRoute.test.js src/__tests__/persistence-layer.test.js src/__tests__/ticketUpdateDependencyAuth.test.js` |
| FR2 | Backend unit/route + agent unit | `backend/src/__tests__/secondReviewService.test.js`, `backend/src/__tests__/secondPassRoute.test.js`, `agent/src/test/java/com/vibecode/agent/service/ApiServiceHarnessTest.java`, `agent/src/test/java/com/vibecode/agent/harness/ReviewWorkerTest.java` | No-run hides pass/second/prior findings; route skipped shape; agent ignores leaked pass/second | `cd backend && npx jest --runInBand src/__tests__/secondReviewService.test.js src/__tests__/secondPassRoute.test.js` `cd agent && mvn test` |
| FR3 | Backend unit | `backend/src/__tests__/ticketReadinessProjection.test.js`, `backend/src/__tests__/ticketReadinessBacklog.test.js` | Parity with single checks; waiver/expiry/grandfather; ordering; bounded query count; custom template | `cd backend && npx jest --runInBand src/__tests__/ticketReadinessProjection.test.js src/__tests__/ticketReadinessBacklog.test.js` |
| NFR1 | Backend regression/contract | `backend/src/__tests__/ticketController.test.js`, `backend/src/__tests__/ticketService.test.js`, `backend/src/__tests__/openapiGitWebhookContract.test.js` | Existing controller/service behavior; generated OpenAPI matches live JSDoc | `cd backend && npx jest --runInBand src/__tests__/ticketController.test.js src/__tests__/ticketService.test.js src/__tests__/openapiGitWebhookContract.test.js` |
| NFR2 | Backend security regression | `backend/src/__tests__/projectReadAuthorization.test.js`, `backend/src/__tests__/projectReadAuthRoute.test.js`, `backend/src/__tests__/secondPassRoute.test.js` | Missing identity/outsider/project_admin denied; no cross-project rows; skipped decision exposes no verdict | `cd backend && npx jest --runInBand src/__tests__/projectReadAuthorization.test.js src/__tests__/projectReadAuthRoute.test.js src/__tests__/secondPassRoute.test.js` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author self-check | None. | — | — |
| 1 | independent reviewer | `TicketService.update` fetched its dependency graph via read-scoped `Ticket.findByProject`, returning `[]` for permitted non-member write actors (`project_admin` or ticket owner via `canActOnTicketProject`) and bypassing cycle detection. Also flagged status/completion claims ahead of merge, resolved pass identity written into skipped decision events, unscoped `Ticket.findByStatus` SQL, and an optional direct-call auth gate in `ProjectService.getMemberships`. | Added explicit write-policy `Ticket.findByProjectForDependencyGraph` and wired `update` to it; scoped `findByStatus` SQL and separated the explicit scheduler query; always authorized `getMemberships`; skipped events now record null pass identity/fallback; corrected `00`/index/deferred-register status claims. Added unit regressions and a real-PG predicate/role integration test in `57860056`. | Pending independent re-review |
| 2 | independent reviewer (re-review at `9c196279`) | `TicketService.getOne` denied a non-member ticket owner, breaking the existing ticket-detail/edit/status workflow and Cypress `07-ticket-assignment.cy.ts` (3/3 failed). | Allowed ticket-owner self-detail reads in `TicketService.getOne` while keeping project-wide reads membership-scoped; added service and route regressions for owner non-member 200 and outsider 403. | `fc3ddf6b`; targeted backend tests passed; re-review pending |
| 3 | Jenkins build #8 / review follow-up | Even after ticket detail was readable, `07-ticket-assignment.cy.ts` failed at the assignee `<select>` (`E2E Admin` option missing) because `/projects/:id/users` called `ProjectService.getOne` and rejected the non-member ticket owner with 403. | `getProjectUsers` now falls back to ticket ownership in the project (`tickets.owner_id`, non-deleted) when project access returns 403; non-owners still receive 403. Added controller regressions for owner-allowed and outsider-denied assignee lookup. | `ba82bdec`; targeted tests 24/24; full backend 308 suites / 4094 tests |
| 4 | Jenkins integration suite / review follow-up | Two bash integration regressions after fg-175 read scoping: `ticket_project_membership.test.sh` expected a non-member `project_admin` ticket write to return 200 but the write controller called the membership-only read path in `TicketService.getOne` and returned 403; `user_role_access.test.sh` still expected a non-member regular user to list project tickets, while fg-175 intentionally requires membership (`project_admin` is not a read bypass). | Added a `{ forWrite: true }` policy option to `TicketService.getOne` (uses `canActOnTicketProject`, preserving admin/owner write bypass) and wired `updateTicket`/`changeStatus` to it while keeping read endpoints membership-scoped; added API/controller/service route regressions. Updated `user_role_access.test.sh` to assert 403 for a non-member list, then grant membership and assert a project member can list. Rebased onto `master` after #661/#662 and reconciled planning index rows. | `70fd2d1a`; targeted backend 70/70, full backend 316 suites / 4155 tests, lint 0 errors; planning/template/claims checks and `git diff --check` passed |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `064ade11` | `bash scripts/verify-local.sh` passed: backend 296 suites / 3946 tests + coverage, backend lint 0 errors, frontend 94 files / 908 tests + lint/typecheck/build, agent 1775 tests (10 skipped), planning checks clean; `node planning/verify-matrix.js --suite fg-175` 5/5 passed; OpenAPI generated + frontend client refreshed | PR #663 open for review; tests passed |
| 2026-12-30 | `57860056` | Round 1 fix: `cd backend && npx jest --runInBand --passWithNoTests` 297 suites / 3956 tests passed; real-PG `npx jest --config jest.integration.config.js --runInBand src/__tests__/integration/projectReadAuthorization.integration.test.js` 3/3 passed; `cd backend && npm run lint` 0 errors (39 pre-existing warnings); `node planning/check-planning.js`, `node planning/check-claims.js`, `node planning/check-templates.js` passed; `node planning/verify-matrix.js --suite fg-175 --timeout 300` 5/5 passed (including agent `mvn test`); `git diff --check` clean | PR #663 in review (unmerged); Round 1 findings fixed, re-review pending |
| 2026-12-31 | `fc3ddf6b` | Targeted backend: `npx jest --runInBand src/__tests__/projectReadAuthorization.test.js src/__tests__/projectReadAuthRoute.test.js src/__tests__/ticketUpdateDependencyAuth.test.js` 24/24 passed; full backend `npx jest --runInBand` 299 suites / 4024 tests passed | PR #663 reviewer re-review fix for ticket-owner non-member detail access |
| 2026-12-31 | `ba82bdec` | Targeted backend `projectControllerUsers`/`projectReadAuthorization`/`projectReadAuthRoute` 24/24; full backend `npx jest --runInBand` 302 suites / 4050 tests | PR #663 ticket-owner assignee lookup regression fixed |
| 2026-12-31 | `70fd2d1a` | Targeted backend `api-ticket-put`/`ticketController`/`projectReadAuthorization`/`projectReadAuthRoute`/`ticketProjectAuthorization` 70/70; full backend `npx jest --runInBand` 316 suites / 4155 tests; `npm run lint` 0 errors (39 pre-existing warnings); planning/template/claims checks and `git diff --check` clean; rebased onto `master` after #661/#662 | PR #663 integration-suite regressions fixed (project-admin writes and membership-scoped ticket listing), re-review pending |
