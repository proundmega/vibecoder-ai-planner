# 01 — Requirement (fg-179)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), file operations
> (`04`), deferred table (`00`).

## Problem

The fg-54 control plane stores node heartbeats, runtime status, harness run
outcomes and provider model verification state, but there is no bounded
health/alert read for node-down, runtime crash-loop or model verification
failures (fg-54 D13). The fg-33 durable-harness work (FR10/D10) left only a
manual runbook for stuck runs/leases, with no explicit, audited operator
force-clean-restart action.

## Goals

1. Deliver a bounded, read-only fleet health API derived from existing fleet,
   heartbeat, run-outcome and model verification data, tenant-scoped and
   redacted, and expose it in the agent fleet UI with filtering and drilldown.
2. Add an explicit operator force-clean-restart action for stuck runs/leases
   that requires confirmation and an idempotency key, updates state atomically,
   clears stale ownership, preserves evidence and reuses existing reconcile
   gates.
3. Cover both changes with backend unit/route and real-PostgreSQL integration
   tests, plus frontend API/component tests, without a database migration.

## Non-goals

- External alert delivery, alert acknowledgement/history or a time-series
  store (see `00` deferred register).
- A new frontend mutation workflow for force-clean-restart (see `00` D3).
- Changing publish, review, merge, autonomy, QA or security gates.
- New cloud/plugin/external services or agent-side Java changes.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Existing `agent_nodes`, `agent_runtimes`, `agent_node_grants`, `harness_runs`, `harness_leases`, `harness_task_leases`, `ticket_questions`, `work_tasks`, `provider_models`, `provider_credentials` and `harness_events` tables suffice; no migration is needed. | Schema work or a migration would be required. | Migration inspection; real-PG `fleetHealthControls.integration.test.js`. | validated |
| A2 | `HarnessRunService.reconcileRun` already enforces latest-run, publish-evidence, fix-flow, ticket-PR and QA guards. | Force restart could bypass a review/publish gate. | `reconcileRun` SQL guards; integration publish-evidence test. | validated |
| A3 | `harness_events` is append-only and accepts a new `audit.operator` type without schema changes. | Audit persistence or retention could fail. | Existing append-only store/tests; integration audit assertions. | validated |
| A4 | Existing frontend conventions (`client.ts`, `Vue 3`, typed API modules, `Vuetify`-free local components) support a hand-typed fleet health client and panel without generated-client runtime use. | Extra generated-client wiring would be needed. | `frontend/src/api/fleetHealth.ts`, `FleetHealthPanel.vue`, typecheck/lint/tests. | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `GET /api/v1/fleet/health` returns a bounded, read-only health snapshot with `node_down`, `runtime_crash_loop` and `model_verification_failure` alerts derived from existing node/runtime/run/model-verification data. It supports `projectId`, `severity`, `kind`, `nodeId`, `runtimeId`, `limit` filters, bounded SQL reads (`LIMIT`/`max+1` truncation), tenant scoping and redacted error text. Callers must be JWT `member`/`project_admin`/`super_admin` with `DASHBOARD_READ`; project scope requires ownership/membership and global scope is super-admin only. | `FleetHealthService` unit tests cover alert derivation, scoping, filters, caps/truncation, empty state, redaction and env thresholds; route tests cover auth/roles/permissions/membership/filter validation; real-PG integration test proves SQL/scope/redaction. |
| FR2 | The Agent Fleet UI contains a Fleet Health panel with overall status, severity and count summary, alert rows with severity/kind/message/time, severity/kind/node/runtime filtering, clear filters, agent/runtime drilldown links (`/agents/:id`), bounded polling (pausable when hidden, no overlapping reads, cleanup on unmount), manual refresh, and empty/error/retry states. The API client is strict-TypeScript typed and sends only non-empty query parameters. | Frontend API test checks URL/query serialization; Vitest component tests cover rendering, filtering/drilldown, empty states, error/retry, bounded polling/cleanup and manual refresh; typecheck/lint pass. |
| FR3 | `POST /api/v1/harness/runs/:runId/force-clean-restart` is an explicit operator action requiring JWT `member`/`project_admin`/`super_admin` with `TICKET_UPDATE`, project membership (super-admin exempt), a UUID run id, trimmed reason 3–500 chars, `confirm === true` and an 8–128 char safe `idempotencyKey`. In one transaction it locks the run row, replays an existing audit for the same key, deletes ticket/task leases, terminates a `running` or `dead_letter` run as `failed` with a redacted reason, expires pending questions, resets an affected `work_tasks` row (`pending`, or `dead_letter` at retry limit with `OPERATOR_FORCE_CLEAN_RESTART`/`RETRY_LIMIT`), preserves publish evidence/checkpoints/workspace fields, and writes an append-only `audit.operator` event with actor, reason, idempotency key and result summary. It returns 200 with an idempotent replay for the same key, 409 for succeeded runs even with an active lease or terminal-without-lease runs, and runs the normal `reconcileRun` gate afterwards for non-task runs. | Service unit tests cover validation, atomic update/lease/audit, evidence preservation, dead-letter/task handling, idempotent replay, concurrent/terminal conflict, audit failure rollback and reconcile failure; route tests cover authorization/validation/status mapping; real-PG integration test covers atomic restart, replay, concurrent same/different keys and publish-evidence reconciliation. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | Fleet health reads must not expose secrets or unbounded scans: no credential/key columns are selected, error text is redacted, every query is tenant-scoped before `LIMIT`, result caps report truncation, and permissions/project membership are enforced before service calls. Force-clean-restart must reject agents, legacy `user` role JWTs and cross-project callers, store only redacted reasons and never overwrite publish evidence or bypass existing publish/review/merge/autonomy/QA/security gates; audit rows remain append-only. Defaults are safe with no migration and existing endpoint behavior unchanged. | Unit/route/integration tests prove redaction, SQL limits/scoping, permission boundaries, gate-preserving reconcile behavior and append-only audit; existing harness/fleet/frontend suites stay green. |
| NFR2 | Force-clean-restart must be safe under concurrent state changes and retries: row-level `FOR UPDATE` serialization plus deterministic audit dedupe make same-key concurrent calls converge to one mutation/one audit, different-key concurrent calls leave one winner and reject the loser, and audit-write failure rolls back all transaction changes. Existing harness/fleet APIs and UI behavior remain backward compatible. | Service/concurrency tests and real-PG race tests cover same-key/different-key concurrency, rollback on audit failure, idempotent replay and backward-compatible existing suites. |

## In scope

- Backend fleet health service, route, validator, OpenAPI JSDoc/spec and tests.
- Backend force-clean-restart service method, route, validator, audit support
  and tests.
- Frontend typed fleet health API, Fleet Health panel in Agent Fleet view and
  tests.
- Planning suite, generated API artifacts and index/deferred reconciliation.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | New `GET /api/v1/fleet/health` and `POST /api/v1/harness/runs/:runId/force-clean-restart`; existing routes unchanged. OpenAPI spec/client regenerated. | `backend/src/api/fleetHealth.js`, `backend/src/api/harnessRuns.js`, `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/services/HarnessService.ts` |
| Database/migrations | None; reuses existing tables and append-only `harness_events`. | `backend/src/migrations/` unchanged; integration suite |
| Frontend | New typed API module and Fleet Health panel embedded in `AgentList.vue`; no new route or permission model. | `frontend/src/api/fleetHealth.ts`, `frontend/src/components/FleetHealthPanel.vue`, `frontend/src/views/AgentList.vue` |
| Agent/harness | No Java agent changes; `audit.operator` is backend-only and agents cannot write audit events. | `agent/` unchanged |
| Permissions/auth | Fleet health requires `DASHBOARD_READ` + operator role/project scope; force restart requires `TICKET_UPDATE` + operator role/project scope and rejects agent credentials. | Route tests |
| Background jobs/external calls | None; read-only health queries and transactional operator action only. | `FleetHealthService`, `HarnessRunService.forceCleanRestart` |
| Configuration | Optional bounded thresholds `FLEET_NODE_DOWN_MINUTES` (default 10), `FLEET_CRASH_LOOP_THRESHOLD` (default 3), `FLEET_CRASH_LOOP_WINDOW_MINUTES` (default 60); invalid or out-of-range values fall back to defaults. No feature flag required. | Service tests; `.env.example` commented defaults |
| Downstream tickets | Closes fg-54 D13 and fg-33 D10 when merged; fg-33 D10/F10 runbook manual path remains compatible. | `planning/DONE/fg-54-agent-fleet/00_ARCHITECT_CHECKLIST.md`, `planning/DONE/fg-33-durable-harness-execution/00_ARCHITECT_CHECKLIST.md` |
| Rollback | Revert the code/docs commit; no data migration or destructive schema change. Existing stored data is untouched. | Git revert |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- Alert delivery channels, alert history/acknowledgement and time-series
  storage — see `00` D1, D2, D4.
- Frontend force-clean-restart control and audit viewer — see `00` D3.

## Dependencies

- Depends on: fg-33 (durable runs/leases/reconcile), fg-41 (append-only event
  audit, redaction), fg-54 (nodes/runtimes/grants/model registry), fg-38
  (per-run budget reservation clearing).
- Blocks: none.
