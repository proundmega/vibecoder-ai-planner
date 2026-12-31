# 03 — Implementation (fg-173)

## Plan

1. **Bounded backend read contract** — add approvals list service/route/validator,
   bounded pending integration approval status field and OpenAPI schema —
   verify: `cd backend && npx jest --runInBand src/__tests__/workRoutes.test.js src/__tests__/workPlanService.test.js`
2. **Typed frontend wrapper and contract** — add allowlisted `api/work.ts`,
   validator/contract coverage and regenerate OpenAPI/client —
   verify: `cd frontend && npx vitest run src/__tests__/workApi.test.ts src/__tests__/api-contract.test.ts`
3. **Ticket read-and-approve panel** — add `WorkOperationsPanel.vue` with plans,
   tasks, handoffs, approvals, integration evidence and approval actions; embed
   in `TicketDetail` with permission/default-off gating —
   verify: `cd frontend && npx vitest run src/__tests__/workOperationsPanel.test.ts src/__tests__/ticketDetail.test.js`
4. **Project surface and final checks** — add `ProjectWork.vue` route and
   ProjectDetail/TicketDetail links; run planning checks, matrix, lint,
   typecheck, build and full local verification.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/WorkPlanService.js` | MODIFY | Add bounded `listApprovalsForTicket` and scoped `getPendingIntegrationApproval`; include `pendingApproval` in `getStatus`. |
| `backend/src/services/WorkIntegrationService.js` | MODIFY | Include bounded sanitized `hits` (max 50, path 512 / category 64 chars) in the integration `work.approval_required` event payload. |
| `backend/src/api/work.js` | MODIFY | Add `GET /tickets/:ticketId/work/approvals` with OpenAPI JSDoc, human JWT, read permission, query validation and membership check. |
| `backend/src/validators/work.js` | MODIFY | Add `approvalsQuerySchema` (`limit` 1–200, optional UUID `taskId`). |
| `backend/src/api/openapi-spec.js` | MODIFY | Add bounded `WorkApproval` schema. |
| `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/**` | MODIFY | Regenerate OpenAPI spec/client artifacts. |
| `backend/src/__tests__/workRoutes.test.js`, `workPlanService.test.js`, `workIntegrationService.test.js`, `openapiWorkContract.test.js` | MODIFY/CREATE | FR1/FR3 route/service/producer/schema tests for approval reads, validation/auth, bounded query, pending integration approval hits and task-head no-event case, integration rejection and WorkApproval OpenAPI schema. |
| `frontend/src/api/work.ts` | CREATE | Typed wrappers and allowlisted snake_case/payload mapping for ticket/project work reads and approval actions. |
| `frontend/src/api/validator.ts`, `frontend/src/__tests__/api-contract.test.ts` | MODIFY | Add `WorkApproval` schema validator and contract coverage. |
| `frontend/src/components/WorkOperationsPanel.vue` | CREATE | Ticket operations panel with read states, integration/handoff rendering and gated approval forms; integration approval form is gated on latest-plan event-derived `pendingApproval`, distinguishes task-head escalation, and clears stale integration head SHAs on plan switch/reload. |
| `frontend/src/views/ProjectWork.vue`, `frontend/src/router/index.ts`, `frontend/src/views/ProjectDetail.vue`, `frontend/src/views/TicketDetail.vue` | CREATE/MODIFY | Project work view/route, ProjectDetail link, TicketDetail embedded panel/entry. |
| `frontend/src/__tests__/workOperationsPanel.test.ts`, `workApi.test.ts`, `projectWork.test.ts`, `ticketDetail.test.js`, `projectDetailRouting.test.ts` | CREATE/MODIFY | FR2–FR4/NFR1 Vitest coverage for rendering, mapping, actions, permissions, default-off/empty/error/truncated states, links and routing. |
| `planning/fg-173-multi-agent-ui/**`, `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | CREATE/MODIFY | Full planning suite and index rows. |

## Dependencies

- `fg-40` work APIs/tables/default-off flag and existing fg-52/fg-139/fg-156
  approval/autonomy gates; no new runtime dependency.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit/API | `backend/src/__tests__/workRoutes.test.js`, `backend/src/__tests__/workPlanService.test.js`, `backend/src/__tests__/workIntegrationService.test.js` | fg-173 approvals GET auth/validation/bounds, service query/UUID filter, pending integration approval head/bounded hits, producer event hits and task-head no-event case | `cd backend && npx jest --runInBand src/__tests__/workRoutes.test.js src/__tests__/workPlanService.test.js src/__tests__/workIntegrationService.test.js` |
| FR2 | Frontend unit/mapping | `frontend/src/__tests__/workOperationsPanel.test.ts`, `frontend/src/__tests__/workApi.test.ts` | fg-173 rendering of plans/tasks/handoffs/integration/approvals, loading/empty/error/default-off/truncated states, task-head escalation vs event-gated form, older-plan scoping, allowlist mapping | `cd frontend && npx vitest run src/__tests__/workOperationsPanel.test.ts src/__tests__/workApi.test.ts` |
| FR3 | Frontend component/API | `frontend/src/__tests__/workOperationsPanel.test.ts`, `frontend/src/__tests__/workApi.test.ts`, `backend/src/__tests__/workRoutes.test.js` | fg-173 approval payloads/rationale/SHA validation/errors/permission gating, approve/reject for plan/task/integration, stale head clearing and wrapper posts | `cd frontend && npx vitest run src/__tests__/workOperationsPanel.test.ts src/__tests__/workApi.test.ts` `cd backend && npx jest --runInBand src/__tests__/workRoutes.test.js` |
| FR4 | Frontend view/routing | `frontend/src/__tests__/projectWork.test.ts`, `frontend/src/__tests__/projectDetailRouting.test.ts`, `frontend/src/__tests__/ticketDetail.test.js` | fg-173 project work rows/links/states, ProjectDetail link, TicketDetail panel/link visibility | `cd frontend && npx vitest run src/__tests__/projectWork.test.ts src/__tests__/projectDetailRouting.test.ts src/__tests__/ticketDetail.test.js` |
| NFR1 | Backend/Frontend security | `backend/src/__tests__/workRoutes.test.js`, `frontend/src/__tests__/workApi.test.ts`, `frontend/src/__tests__/workOperationsPanel.test.ts` | Agent/non-member denial, permission/default-off gating, secret-sentinel absence and http(s)-only PR link | `cd backend && npx jest --runInBand src/__tests__/workRoutes.test.js` `cd frontend && npx vitest run src/__tests__/workApi.test.ts src/__tests__/workOperationsPanel.test.ts` |
| NFR2 | Contract/full checks | `frontend/src/__tests__/api-contract.test.ts`, `backend/src/__tests__/openapiWorkContract.test.js` | WorkApproval OpenAPI schema/route and validator acceptance/rejection, generated API sync, full local verification | `cd backend && npx jest --runInBand src/__tests__/openapiWorkContract.test.js` `cd frontend && npx vitest run src/__tests__/api-contract.test.ts` `bash scripts/check-generated-api.sh` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Author self-check (deterministic checks + targeted/full tests) | none | Implementation and regression tests added; matrix and generated artifacts verified | independent review requested |
| 1 | Independent review | 2 blocking: (1) integration `work.approval_required` emitted no `hits` so `pendingApproval.hits` was always empty; (2) integration-approval form appeared from plan status/error alone, including task-head escalations with no integration event. Also: documented `WorkApproval` OpenAPI schema was missing from spec/generated artifacts; pending approval/head state leaked when viewing an older plan or after refresh; reject coverage was thin. | Fixed in `988521d1`: producer emits bounded sanitized `hits` in the integration event with producer/status tests; panel gates the form on latest-plan event-derived `pendingApproval`, shows a distinct task-head escalation notice pointing at task approvals, hides the form when no event exists, clears/restores stale integration head SHA on plan switch/reload; added `WorkApproval` OpenAPI schema/approval response and regenerated spec/client; added integration reject route/component tests and stale/older-plan/task-head regression tests. | pending re-review |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `3889e097` | `bash scripts/verify-local.sh` passed (backend 293 suites / 3925 tests, frontend 97 files / 929 tests, contract 46, agent 1773 tests with 10 skipped); `node planning/verify-matrix.js --suite fg-173` 6/6; generated API and planning checks clean | PR #654 open; implementation and tests pass |
| 2026-12-30 | `988521d1` | Round-1 review fix: `bash scripts/verify-local.sh` passed (backend 294 suites / 3929 tests with coverage 80.84% lines, frontend 97 files / 933 tests with coverage 92.65% lines, contract 46, build/typecheck/lint clean, agent 1773 tests with 10 skipped); `node planning/verify-matrix.js --suite fg-173` 6/6 real; `node planning/check-claims.js` and planning check/template/test scripts passed; generated API artifacts clean | PR #654 open; both blocking findings and doc/scope/reject notes resolved, re-review pending |
