# 01 — Requirement (fg-46)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), file operations
> (`04`), deferred table (`00`).

## Problem

Operators cannot see where live work is queuing, which stage is the bottleneck,
how long harness steps take, how much provider usage costs, or whether review,
fix, QA, merge or readiness signals are healthy. There is no queue depth/age
view, and existing harness dashboards expose only run/cost aggregates.

## Goals

1. One canonical JavaScript stage model for live tickets, status-first and
   fg-45 readiness-aware.
2. One read-only, project-scoped JSON endpoint authorized with the user JWT and
   membership, plus a super_admin global view.
3. A Vue flow view with bottleneck, WIP, throughput, harness/provider/review/
   fix/merge/storage/readiness/QA/task evidence and explicit nullable states.
4. Optional sources degrade to `null`; no prompts, secrets or source content.

## Non-goals

- No new run identifier, no migration, no write path, no Prometheus/Grafana or
  alerting stack in this phase; no provider latency/error instrumentation.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | `ProjectAccessService.assertProjectMember`/`actorUserId` is the shared membership contract for new project-scoped reads. | Membership checks could drift; tests cover member/outsider/global/agent-owner identity. | `flowMetricsRoutes.test.js`, existing fg-45 helper | validated |
| A2 | Target databases have the fg-31/32/33/36/40/41/44/45/159 tables; if an optional table or column is absent the section degrades to `null`. | Missing tables/columns would error or fabricate zero instead of rendering not-instrumented. | Service tests simulate `42P01` for every optional table and `42703` for old-schema columns | validated |
| A3 | Backend process `statfs` is an acceptable Phase-0 host storage signal; absence returns `null`. | Storage pressure would look wrong or leak a path; UI shows not-instrumented. | `queryStorage` tests + no path in payload | validated |
| A4 | Status-first derivation is sufficient because normal pickup/status writes only `status`. | Stage counts would misclassify active work; table-driven precedence tests cover it. | `deriveStage` table tests | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `GET /api/v1/metrics/flow` returns exact stage counts, p50/p95 age and oldest ticket for the seven summary stages (`backlog`, `planning`, `ready`, `in_progress`, `review`, `human_approval`, `done`), derived only by JS `deriveStage`; `assigned` folds into `in_progress`. Status-first precedence classifies `plan_approved_at` without `ready_at`, `planning_status='review'`, and expired waivers as planning/not-ready; stale phase never overrides active status. | Table-driven `deriveStage` cases pass; fixture stage counts reconcile with live ticket total and stage substates report assigned/fix. |
| FR2 | WIP covers active stages; done throughput reports selected window (`24h|7d|30d|90d`), last 7 days and per-day rate; changing `window` never shrinks stage counts. | Service test compares windows and WIP; stage arrays remain identical. |
| FR3 | Flow timing reports approximate stage age basis (flagged) and harness run p50/p95 plus clone/prompt/verify/publish step durations from `harness_runs`/`harness_checkpoints` when available; unavailable data is `null`. | Service harness tests with rows and missing tables. |
| FR4 | Agent pool reports busy, idle, starting and capacity from `pool_leases`/`agent_runtimes`; no `failed` state is emitted. | Service test asserts exact counts and absence of `failed`. |
| FR5 | Provider metrics report tokens, cost, requests and bounded per-model totals from `usage_logs`; latency and errors are `null`. | Service provider test and frontend not-instrumented render. |
| FR6 | Review/fix metrics report rounds, request-changes rate, findings by severity, fix rounds and escalations from `ticket_review_attempts`, `ticket_review_findings` and `ticket_fix_requests`; missing tables return `null`. | Service populated and missing-table tests. |
| FR7 | Merge metrics are `mergeKnown:false`/`merge:null` when unavailable, otherwise read `merge_queue` for merged count, average merge time, conflict rate, stale PRs and stale queued entries; time-to-approval is `null` until instrumented. | Service present/missing merge tests and view state test. |
| FR8 | Storage reports host disk free bytes and inodes free when `statfs` is available, otherwise `null`, without exposing paths. | Service success/failure tests and payload check. |
| FR9 | Evidence reports bounded QA verdicts, multi-agent work-task status counts and readiness blocked/top codes; `judge` is `null`; payload is token-free. | Service QA/tasks/readiness tests and NFR1 no-leak test. |
| FR10 | Live project tickets are scanned with keyset pagination (`deleted_at IS NULL`, bounded page size) up to `FLOW_MAX_SCAN_TICKETS` (default 50000); exceeding it returns `truncated:true`, `sampleSize`, `truncatedAt`; soft-deleted tickets are excluded from counts and done totals. | Service multi-page, cap/truncation and soft-delete tests; view truncated warning test. |
| FR11 | Route requires user JWT, `DASHBOARD_READ`, validated `projectId`/`window`; project views call `ProjectAccessService.assertProjectMember(userId, projectId, {role})`; global view requires `super_admin`; `METRICS_TOKEN` is rejected and never user auth. | Route tests cover member, outsider 403, owner userId, super_admin global, non-super global 403, token-only 401 and Joi 400. |
| FR12 | OpenAPI JSDoc + generated spec/client/validator/contract test cover the endpoint; new `/flow` route, nav link and typed API client render a Flow view with project selector (super_admin global), window selector, bottleneck highlight, loading/empty/error/truncated and not-instrumented states, no raw JSON. | Generated artifact check, contract test, API client test and Flow view Vitest suite pass. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | Payloads and UI never expose prompts, secrets, source content, ticket descriptions/titles, QA summaries/evidence, review messages, fix feedback or raw DB rows. | Service sentinel test scans serialized payload; view test checks no raw JSON. |
| NFR2 | Read-only and bounded: no migrations or writes; optional table/column probes (`42P01`/`42703`) degrade to `null`; scan/rows/reads bounded and cached for 30s by default (`FLOW_CACHE_TTL_SECONDS`, 0 disables). | Missing-table/column suite, cap tests, cache test; no migration diff. |
| NFR3 | Existing `/metrics` scrape auth, routes, services, UI suites and contract stay intact; generated artifacts are current and lint/typecheck/build/planning checks pass. | Full `verify-local`, existing `metricsApi.test.js`, generated API check, planning checks. |

## In scope

- Backend `FlowMetricsService`, Joi validator, route `/api/v1/metrics/flow`,
  OpenAPI schema/spec and tests.
- Frontend typed API client, validator schema, contract test, `/flow` route,
  nav/project links and `FlowObservability.vue` with tests.
- Planning suite refresh and index labels.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Add `GET /api/v1/metrics/flow` (JWT + `DASHBOARD_READ`, server-side read-only) | `backend/src/api/flowMetrics.js`, OpenAPI |
| Database/migrations | None; read-only queries over existing/optional tables | no migration files changed |
| Frontend | New `/flow` view, API client, validator schema, nav/project links | `frontend/src/views/FlowObservability.vue` |
| Agent/harness | None; consumes existing run/checkpoint/event tables only | no agent code changed |
| Permissions/auth | Existing `DASHBOARD_READ` + `ProjectAccessService`; global super_admin only; `METRICS_TOKEN` rejected | route + tests |
| Background jobs/external calls | None; statfs is local host read; no provider calls | service |
| Downstream tickets | Defers evaluation panel (fg-37), judge events (fg-161), provider instrumentation (fg-41), alerts/Grafana | `00` deferred register |
| Rollback | Revert route/service/view/spec/docs; no schema rollback needed | git revert |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- Evaluation metrics panel, provider latency/error instrumentation, Prometheus/
  Grafana/alerts/retention, structured judge events, multi-host storage and
  real-PG integration fixture — see `00` D1-D8.

## Dependencies

- Depends on: fg-30, fg-31, fg-32, fg-33, fg-36, fg-41, fg-44, fg-45 and the
  fg-159/fg-40/fg-161 tables present on master.
- Blocks: none.
