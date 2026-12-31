# 01 — Requirements (fg-153)

## Problem

`Dashboard.vue` shows a project list and usage, `ApprovalsQueue.vue` lists
approvals globally, and `QuestionInbox.vue` lists questions with a project
filter. There is no permission-scoped portfolio snapshot of project health, no
single ranked “needs attention” feed spanning approvals, questions, blocked
tickets, CI/checks, merge queue, stale runs, budgets or kill switches, and no
one place to answer/approve/merge without opening many project tabs.

## Goals and non-goals

**Goals:** add a permission-scoped portfolio overview API, a canonical
needs-attention item feed, and a Mission Control UI with project health cards
and per-item quick actions reusing existing action APIs.

**Non-goals:** real-time push (`00` D1), external alert delivery (`D2`),
persistent read/unread/digest state (`D3`), cross-project bulk actions (`D4`),
multi-tenant workspace sharing (`D5`) or historical trend snapshots (`D6`).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Canonical tables/endpoints already hold ticket, approval, question, run, CI, queue, budget and autonomy state needed for the overview. | New source-of-truth tables or writes are required. | `tickets`, `approval_requests`, `ticket_questions`, `harness_runs`, `ci_builds`, `merge_queue`, `harness_budget_policies`, `project_autonomy_policies`, `project_repos`, `usage_logs`. | open |
| A2 | Project visibility for a user is owner, member or super-admin; the API can select visible projects without exposing others. | Authorization rules must be centralized first. | `ProjectService`/`Project` ownership plus `project_memberships` and permission middleware. | open |
| A3 | Existing approval/question/merge action endpoints are safe to call from Mission Control without new write endpoints. | Additional action proxies/authorization work are needed. | `ApprovalsQueue.vue`, `QuestionInbox.vue`, `TicketMergeAction.vue` and API clients. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Add a permission-scoped portfolio overview service/API (`GET /api/v1/portfolio/overview`) returning visible non-deleted projects with per-project health: ticket counts by status/phase including blocked/review/human_approval, active/stale runs, pending approvals, open questions, merge-queue/CI failure signals, current spend/budget, autonomy mode/canary/kill-switch state, repository connectivity and last activity; bounded response, no credentials/secrets/raw logs. | Route/service tests: only owner/member/super-admin projects returned; another owner's project excluded; counts match fixture rows; empty state; response bounded and token-free; pagination/filter support where needed. |
| FR2 | Add a canonical attention feed (`GET /api/v1/portfolio/attention`) derived from existing sources: pending approvals, pending questions, blocked/ready-gate tickets, failed required checks/CI builds, failed/stale merge queue entries, stale/error runs, budget/kill-switch alerts and external-merge notices; items include canonical id/type/projectId/ticketId/runId/severity/timestamp/title/summary/link/action metadata, are project-scoped and filterable/sorted deterministically. | Service/route tests cover each source category, cross-project denial, severity/timestamp sort, project/type/severity filters and cursor/pagination bounds; repeated reads do not mutate source rows or create duplicates. |
| FR3 | Replace/enhance the dashboard route with a Mission Control UI: project health cards, filterable unified attention inbox, links to project/ticket/run, per-item quick actions that call existing approval/question action APIs (approve/reject, answer/allow/reject/continue/abort), loading/error/empty states, manual refresh and visibility-aware polling; no new privileged shortcut. | Vitest component/view tests cover health cards, feed rendering/order/filter, quick action payloads and post-action refresh/error display, empty/loading/error states and permission-hidden actions; typecheck/build pass. |
| FR4 | Show project health details including ticket breakdown, active/queued runs, pending human actions, CI/merge queue state, spend/budget and autonomy stage/kill-switch/canary readiness with deep links to existing project tabs; project scoping and visibility remain consistent with FR1. | Backend field tests + frontend tests for every health metric and deep link; missing/forbidden project does not leak data; existing Dashboard/Approvals/Questions behavior remains available. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Authorization and privacy: every query is scoped to visible projects/permissions; no cross-project aggregation leakage, tokens, credentials, prompts or raw log text; attention items contain bounded summaries only. | Authorization tests with multiple owners/members and forged project filters; payload/sentinel tests assert no secret/credential values; HTML/UI contains no token strings. |
| NFR2 | Performance and boundedness: overview uses bounded queries/index-friendly aggregation, caps project/item lists with pagination, avoids unbounded fan-out, and polling is visibility-aware with no overlapping requests. | Service tests assert query count/bounds and caps; large fixture/performance test; frontend polling test verifies pause/cleanup and single in-flight refresh. |
| NFR3 | Compatibility and quality: no breaking existing dashboard/approval/question/merge routes or schemas; additive indexes only if required with rollback; full backend/frontend suites, lint, typecheck and build pass. | Full suites, API contract tests, migration/index rollback tests if added, lint/typecheck/build. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | New `/api/v1/portfolio/overview` and `/attention` endpoints with typed frontend client; existing project/approval/question routes unchanged. | Controller/route tests + API contract |
| Database/migrations | No new tables; reuse canonical rows. If query plans require indexes, add an additive registered migration with rollback. | Migration tests if added |
| Frontend | Dashboard/Mission Control view + attention inbox component; reuse existing API/action wrappers; keep old routes/views functional. | Vitest + typecheck/build |
| Agent/harness | None; read-only aggregation of existing run/event/budget state. | existing agent tests |
| Permissions/auth | Scope by owner/project membership/super-admin and existing permission checks; action buttons remain hidden unless permitted. | authorization tests |
| Background jobs/external calls | No new jobs or provider calls; frontend polling only. | frontend tests |
| Downstream tickets | Provides portfolio surface for `fg-154` intake status, `fg-155` pool leases and `fg-156` autonomy audit/sample alerts. | 00 D1–D6 |
| Rollback | Revert routes/UI/client; no data migration rollback needed unless indexes were added. | migration rollback if any |

## Out of scope

- Real-time push, external alerting/digests, persisted read/dismiss state,
  bulk cross-project actions, multi-tenant workspaces and historical trend
  charts (`00` D1–D6).

## Dependencies

- Depends on: `fg-45` (readiness/ticket state), `fg-51` (traceability),
  `fg-139` (autonomy/canary state), `fg-140` (CI/checks), `fg-151` (review
  gate), `fg-152` (planning matrix tooling).
- Blocks: `fg-156` attention/sample review UI and portfolio visibility for
  `fg-154`/`fg-155`.
