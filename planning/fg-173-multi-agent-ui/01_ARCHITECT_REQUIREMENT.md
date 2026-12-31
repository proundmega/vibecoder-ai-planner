# 01 — Requirement (fg-173)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), file operations
> (`04`), deferred table (`00`).

## Problem

`fg-40` ships work-plan/task/handoff/approval/status routes and UI contract
artifacts, but no operator surface consumes them. There is no bounded read
route for `work_task_approvals` history, and no ticket/project UI to inspect
plans, task DAG state, handoffs/findings/verification, integration
status/head/PR/errors or to perform the human plan/risky-task/integration
approvals the backend requires. Operators must inspect raw responses/DB rows,
and risky metadata can be missed before a human approval decision.

## Goals

1. Add the minimal additive bounded approval-history read endpoint and a
   bounded pending-integration-approval read field using existing auth and
   validation.
2. Add a ticket-scoped read-and-approve multi-agent operations panel backed by
   typed wrappers over existing work APIs, with safe allowlisted display fields
   and all loading/empty/error/disabled/truncated states.
3. Add a project-scoped work overview route/link and ticket/project entry
   points gated by existing permissions.
4. Preserve fg-40 default-off behavior, backend authorization and every
   review/merge/autonomy gate; no schema migration.

## Non-goals

- Interactive task-graph visualization/plan editor, live polling/dashboards,
  cross-ticket approval queue, task claim/retry/integration trigger UI and
  historical actor-name lookup — see `00` deferred register.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Existing work status/plans/tasks/handoffs routes already return bounded, redacted fields (except approvals history and the pending integration approval head/hits). | UI would need more backend changes or could expose unsafe fields. | Route/service inspection; `frontend/src/__tests__/workApi.test.ts` allowlist mapping drops hidden payloads/raw commands/secret sentinels. | open |
| A2 | Existing human permission model (`verifyToken` plus `PROJECT_READ`/`TICKET_READ` reads and `TICKET_UPDATE`/`PROJECT_UPDATE` writes with project membership) remains authoritative. | UI gating could mislead or need new permission codes. | `backend/src/__tests__/workRoutes.test.js` member/agent/permission/validation tests; UI action gating tests. | open |
| A3 | The additive read endpoint needs no schema migration: existing `work_task_approvals` and `harness_events` indexes cover bounded reads. | A migration would be required, increasing risk/rollback scope. | `098_work_orchestration.sql`, `051_harness_events.sql`; no migration in diff. | open |
| A4 | The generated OpenAPI client can remain typed-wrapper-adjacent: UI uses typed domain wrappers consistent with other frontend modules while generated artifacts stay in sync. | Generated-client/contract checks would fail or UI types drift. | `frontend/src/api/work.ts`, `scripts/check-generated-api.sh`, api-contract tests. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Backend exposes `GET /api/v1/tickets/:ticketId/work/approvals` for human JWT callers with `PROJECT_READ` or `TICKET_READ` plus project membership, bounded `limit` (1–200) and `taskId` UUID validation, returning allowlisted `work_task_approvals` rows newest-first with no `SELECT *`; the integration producer emits bounded sanitized `hits` in its `work.approval_required` event, and `GET .../work/status` includes bounded `pendingApproval` head/hits for an `INTEGRATION_APPROVAL_REQUIRED` plan derived from the latest scoped `work.approval_required` event (null when no integration event exists, e.g. task-head escalation). | Route tests cover 200 mapping, query validation 400, agent denial 401, non-member 403; service/producer tests cover bounded query/filter validation, pending approval mapping, bounded emitted hits and task-head no-event case. |
| FR2 | Ticket work panel loads status, plan history/detail, tasks, handoffs and approvals through typed wrappers, displaying plans/version/status/summary, task dependencies/roles/scopes/attempts/status/errors, handoffs/findings/verification/decisions/risks, approval history and integration status/head/PR/verification/errors, with loading/empty/error/disabled/truncated states and default-off visibility. | Vitest API-mapping and component tests assert rendered data, default-off/empty/error/permission/truncated states, sanitized PR links and absence of hidden payload/secret sentinels. |
| FR3 | Humans with `TICKET_UPDATE` or `PROJECT_UPDATE` and enabled orchestration can approve/reject plans, task declared scopes/heads and integration heads from the UI; the integration form is gated on the latest plan's event-derived `pendingApproval` and task-head escalations are distinguished for task approval, task/integration decisions require rationale and valid head SHA where applicable, plan rejection requires rationale, actor context is shown, existing endpoints/payloads are used, errors are surfaced without clearing state, and controls are hidden/disabled otherwise. | Vitest component tests assert approve/reject payloads, rationale/head validation, form gating/older-plan scoping/task-head distinction/stale SHA clearing, actor context, API error display, permission/default-off gating and reload after success; backend route tests confirm agent/non-member denial and reject persistence remain authoritative. |
| FR4 | Project work overview route (`/projects/:id/work`) and navigation links from `ProjectDetail` and `TicketDetail` list project plans with ticket links, status/error/checksum/integration head/PR evidence, permission visibility and loading/empty/error/disabled/truncated states. | Vitest view/routing tests assert route link, plan rows, ticket/PR links, disabled/empty/error/permission/truncated states and TicketDetail panel visibility. |
| NFR1 | Security/privacy/default-off compatibility: UI maps only allowlisted fields (no raw graph/prompt/args/secrets), PR links only render http(s), backend auth/membership/gates remain authoritative and unchanged, default-off behavior and fg-40 review/merge/autonomy gates are untouched, and no migration is added. | Secret-sentinel mapping tests, route auth tests, existing fg-40/autonomy/review regression tests, `git diff` shows no migration, full local verification passes. |
| NFR2 | Quality/contract integrity: generated OpenAPI artifacts, validator and API contract tests are updated; backend/frontend lint, typecheck, unit tests, build, planning checks, matrix and `bash scripts/verify-local.sh` pass. | `scripts/check-generated-api.sh`, api-contract Vitest, `bash scripts/verify-local.sh`, planning checks and `node planning/verify-matrix.js --suite fg-173` pass. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Additive `GET /tickets/:ticketId/work/approvals`; additive `pendingApproval` field on work status; bounded hits added to the integration `work.approval_required` event; OpenAPI `WorkApproval` schema/artifacts regenerated; existing work routes unchanged. | `backend/src/api/work.js`, `backend/src/api/openapi-spec.js`, `backend/src/services/WorkIntegrationService.js`, `frontend/src/api/generated/**`, `frontend/src/api/validator.ts` |
| Database/migrations | None; existing `work_task_approvals`/`harness_events` tables and indexes used read-only. | `backend/src/migrations/098_work_orchestration.sql`, `051_harness_events.sql` |
| Frontend | New `api/work.ts` typed wrappers, `WorkOperationsPanel.vue`, `ProjectWork.vue` view/route, `TicketDetail`/`ProjectDetail` entries; no graph editor. | `frontend/src/api/work.ts`, `frontend/src/components/WorkOperationsPanel.vue`, `frontend/src/views/ProjectWork.vue`, `frontend/src/router/index.ts` |
| Agent/harness | None; agents continue using existing task-bound routes and default-off scheduler. | `agent/` unchanged |
| Permissions/auth | Existing permission codes/membership only; new read route uses `verifyToken` + `PROJECT_READ`/`TICKET_READ` + membership; UI actions mirror `TICKET_UPDATE`/`PROJECT_UPDATE`. | `backend/src/api/work.js`, component `canApprove` prop |
| Background jobs/external calls | None; no new jobs/providers. | n/a |
| Downstream tickets | Partially closes `fg-40` D3 with bounded read/approve UI; graph editor/plan editing remains deferred in `00` D1. | `planning/fg-40-multi-agent-orchestration/00_ARCHITECT_CHECKLIST.md` |
| Rollback | Revert the additive route/UI/docs commit; no migration rollback needed; fg-40 default-off behavior remains. | git revert |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- Graph editor/live updates/cross-ticket queue/claim-retry UI/actor-name lookup
  — see `00` D1–D5.

## Dependencies

- Depends on: `fg-40` (merged implementation foundation; orchestration default
  off), existing fg-52/fg-139/fg-156 approval and autonomy gates.
- Blocks: none.
