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
| `backend/src/api/work.js` | MODIFY | Add `GET /tickets/:ticketId/work/approvals` with OpenAPI JSDoc, human JWT, read permission, query validation and membership check. |
| `backend/src/validators/work.js` | MODIFY | Add `approvalsQuerySchema` (`limit` 1–200, optional UUID `taskId`). |
| `backend/src/api/openapi-spec.js` | MODIFY | Add bounded `WorkApproval` schema. |
| `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/**` | MODIFY | Regenerate OpenAPI spec/client artifacts. |
| `backend/src/__tests__/workRoutes.test.js`, `workPlanService.test.js` | MODIFY | FR1 route/service tests for approval reads, validation/auth, bounded query and pending integration approval mapping. |
| `frontend/src/api/work.ts` | CREATE | Typed wrappers and allowlisted snake_case/payload mapping for ticket/project work reads and approval actions. |
| `frontend/src/api/validator.ts`, `frontend/src/__tests__/api-contract.test.ts` | MODIFY | Add `WorkApproval` schema validator and contract coverage. |
| `frontend/src/components/WorkOperationsPanel.vue` | CREATE | Ticket operations panel with read states, integration/handoff rendering and gated approval forms. |
| `frontend/src/views/ProjectWork.vue`, `frontend/src/router/index.ts`, `frontend/src/views/ProjectDetail.vue`, `frontend/src/views/TicketDetail.vue` | CREATE/MODIFY | Project work view/route, ProjectDetail link, TicketDetail embedded panel/entry. |
| `frontend/src/__tests__/workOperationsPanel.test.ts`, `workApi.test.ts`, `projectWork.test.ts`, `ticketDetail.test.js`, `projectDetailRouting.test.ts` | CREATE/MODIFY | FR2–FR4/NFR1 Vitest coverage for rendering, mapping, actions, permissions, default-off/empty/error/truncated states, links and routing. |
| `planning/fg-173-multi-agent-ui/**`, `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | CREATE/MODIFY | Full planning suite and index rows. |

## Dependencies

- `fg-40` work APIs/tables/default-off flag and existing fg-52/fg-139/fg-156
  approval/autonomy gates; no new runtime dependency.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit/API | `backend/src/__tests__/workRoutes.test.js`, `backend/src/__tests__/workPlanService.test.js` | fg-173 approvals GET auth/validation/bounds, service query/UUID filter, pending integration approval head/hits | `cd backend && npx jest --runInBand src/__tests__/workRoutes.test.js src/__tests__/workPlanService.test.js` |
| FR2 | Frontend unit/mapping | `frontend/src/__tests__/workOperationsPanel.test.ts`, `frontend/src/__tests__/workApi.test.ts` | fg-173 rendering of plans/tasks/handoffs/integration/approvals, loading/empty/error/default-off/truncated states, allowlist mapping | `cd frontend && npx vitest run src/__tests__/workOperationsPanel.test.ts src/__tests__/workApi.test.ts` |
| FR3 | Frontend component/API | `frontend/src/__tests__/workOperationsPanel.test.ts`, `frontend/src/__tests__/workApi.test.ts` | fg-173 approval payloads/rationale/SHA validation/errors/permission gating and wrapper posts | `cd frontend && npx vitest run src/__tests__/workOperationsPanel.test.ts src/__tests__/workApi.test.ts` |
| FR4 | Frontend view/routing | `frontend/src/__tests__/projectWork.test.ts`, `frontend/src/__tests__/projectDetailRouting.test.ts`, `frontend/src/__tests__/ticketDetail.test.js` | fg-173 project work rows/links/states, ProjectDetail link, TicketDetail panel/link visibility | `cd frontend && npx vitest run src/__tests__/projectWork.test.ts src/__tests__/projectDetailRouting.test.ts src/__tests__/ticketDetail.test.js` |
| NFR1 | Backend/Frontend security | `backend/src/__tests__/workRoutes.test.js`, `frontend/src/__tests__/workApi.test.ts`, `frontend/src/__tests__/workOperationsPanel.test.ts` | Agent/non-member denial, permission/default-off gating, secret-sentinel absence and http(s)-only PR link | `cd backend && npx jest --runInBand src/__tests__/workRoutes.test.js` `cd frontend && npx vitest run src/__tests__/workApi.test.ts src/__tests__/workOperationsPanel.test.ts` |
| NFR2 | Contract/full checks | `frontend/src/__tests__/api-contract.test.ts` | WorkApproval validator acceptance/rejection, generated API sync, full local verification | `cd frontend && npx vitest run src/__tests__/api-contract.test.ts` `bash scripts/check-generated-api.sh` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Author self-check (deterministic checks + targeted/full tests) | none | Implementation and regression tests added; matrix and generated artifacts verified | pending independent review |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `3889e097` | `bash scripts/verify-local.sh` passed (backend 293 suites / 3925 tests, frontend 97 files / 929 tests, contract 46, agent 1773 tests with 10 skipped); `node planning/verify-matrix.js --suite fg-173` 6/6; generated API and planning checks clean | PR #654 open; implementation and tests pass |
