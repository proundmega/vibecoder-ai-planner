# 02 — Design (fg-179)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), file
> operations (`04`), status/deferrals (`00`).

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Fleet nodes/runtimes/grants | Yes | `agent_nodes`, `agent_runtimes`, `agent_node_grants`; `backend/src/services/AgentNodeService.js`, `backend/src/api/agentNodes.js` | No aggregate health/alert view; `GET /agent-nodes` is an inventory listing. |
| Heartbeat timestamps | Yes | `agent_nodes.last_seen_at`, `agent_runtimes.last_seen_at`, `harness_runs.heartbeat_at` | No node-down derivation. |
| Run outcomes/leases | Yes | `harness_runs`, `harness_leases`, `harness_task_leases`, `HarnessRunService.js` | D10 force-clean-restart deferred; only agent/reaper lease expiry and operator dead-letter/adopt exist. |
| Model verification state | Yes | `provider_models.status/last_verify_error/last_verified_at`, `provider_registry_events` | No fleet alert surface for failed verification. |
| Harness audit | Yes | `harness_events` append-only store, `HarnessAuditService.js` | `audit.operator` type and operator force-restart audit record absent. |
| Reconcile safety gates | Yes | `HarnessRunService.reconcileRun` | Must be reused rather than bypassed for restarted runs. |
| Frontend fleet view | Yes | `frontend/src/views/AgentList.vue`, `agentNodes.ts` | No health panel; only inventory/runtime management. |
| Migration needed | No | Existing schema | No new tables/columns required. |

**Key insight:** both features are extensions over existing tables, events and
the existing reconcile gates; no migration or agent change is needed.

## Design summary

### Fleet health (FR1/FR2)

`FleetHealthService.getHealth({ scope, filters })` runs four bounded queries:

1. Visible non-revoked nodes (tenant-scoped by project grant, project
   ownership/membership or super-admin global), `LIMIT maxNodes + 1`.
2. Visible non-stopped runtimes for those node ids, scoped to the caller's
   project/tenant: shared-project views only include runtimes pinned to that
   project (`current_project_id`), matching `AgentNodeService.withRuntimes`;
   null-project runtimes stay visible to the node owner/super-admin,
   `LIMIT maxRuntimes + 1`.
3. Failed/dead-letter/budget-exceeded `harness_runs` grouped by the fetched
   runtime ids within the crash-loop window and scoped to the caller's project
   (or accessible projects for user scope; global only for super-admin) via
   `COALESCE(r.project_id, t.project_id)`, `LIMIT runtimeIds.length`.
4. Unverified active-credential `provider_models` with a non-empty
   `last_verify_error`, scoped to project credentials/visible runtime models,
   `LIMIT maxModels + 1`.

Alerts are derived in memory from those bounded lists:

- `node_down`: active node with null `last_seen_at` (warning) or stale beyond
  `FLEET_NODE_DOWN_MINUTES` (warning below 2x, critical at/above 2x).
- `runtime_crash_loop`: runtime with `failedRuns >= FLEET_CRASH_LOOP_THRESHOLD`
  within `FLEET_CRASH_LOOP_WINDOW_MINUTES` (critical).
- `model_verification_failure`: visible unverified model with redacted
  `last_verify_error`; critical when used by a running/pending runtime, warning
  otherwise.

Response includes `generatedAt`, `scope`, `thresholds`, `summary.status`
(`healthy|warning|critical`), bounded `nodes`, `runtimes`, `models`, sorted
`alerts` (critical first), `filters` and truncation flags. Error text fields
pass through `redactText`; credential secrets are never selected.

The frontend panel lives in the Agent Fleet view (gated by `AGENT_READ` and
`DASHBOARD_READ`) and calls `GET /api/v1/fleet/health` without filters, applying
severity/kind/node/runtime filters locally over the bounded response. It polls
every 30s, skips hidden/overlapping reads, stops on unmount, supports manual
refresh and links alerts to `/agents/:runtimeId` and `/agents/:nodeId`.

### Force-clean-restart (FR3/NFR2)

`HarnessRunService.forceCleanRestart(runId, { reason, confirm, idempotencyKey,
actor })` opens one PostgreSQL transaction:

1. `SELECT * FROM harness_runs WHERE id = $1 FOR UPDATE` (concurrency gate).
2. Look up an existing `audit.operator` event for `(run_id, action,
   idempotencyKey)`; if found, commit and return the stored result with
   `idempotent_replay: true` and the audit event id.
3. Reject a `succeeded` run unconditionally with 409 before mutating leases.
4. Delete `harness_leases` and `harness_task_leases` for the run (counts
   returned). Eligibility for remaining statuses: `running` and `dead_letter`
   are restartable; other terminal statuses require an active lease (otherwise
   409).
5. For `running`/`dead_letter`: update the run to `failed` with redacted
   `force-clean-restart: <reason>` error, clear budget reservation, finish
   timestamps/wait tracking, `reconciled_at = NULL`, expire pending
   `ticket_questions`, preserving `head_sha`, `pr_url`, `workspace_path`,
   branch/session/base evidence and checkpoints.
6. If a task run, update `work_tasks` from `claiming|running` to `pending`, or
   `dead_letter` when `attempts > max_retries`, clearing claim ownership and
   setting `OPERATOR_FORCE_CLEAN_RESTART`/`RETRY_LIMIT`.
7. Write the `audit.operator` event inside the same transaction via
   `HarnessAuditService.recordOperator(..., db: client)` with deterministic
   dedupe key `force-clean-restart:<runId>:<idempotencyKey>`, actor, redacted
   reason and result summary.
8. Commit. For non-task runs call existing `reconcileRun(runId)` after commit;
   failures are logged and the crashed run stays eligible for the existing
   reaper. `reconcileRun` applies all publish-adoption, review, fix-flow, latest
   run and QA cancellation guards; published evidence is promoted/adopted, not
   discarded or reset to backlog.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| New `fleet_alerts` table + scheduler | Persistent alert history | Migration, background job, stale alert cleanup, duplicate state. | Rejected for D13; derive bounded current state, defer history to D1/D2. |
| Reuse dead-letter + release-ticket as "restart" | No new endpoint | Two-step non-atomic, no idempotency/confirmation, no single audit, task-run gaps. | Rejected; explicit endpoint with one transaction. |
| Manually reset ticket/lease in force restart | Simple | Duplicates and can bypass reconcile/QA/fix/publish guards. | Rejected; reuse `reconcileRun` after commit. |
| Store idempotency in a new table | Conventional | Migration and new table. | Rejected; append-only `harness_events` dedupe key already exists and is durable. |

## Data model & migrations

No migration. Reuses `agent_nodes`, `agent_runtimes`,
`agent_node_grants`, `provider_models`, `provider_credentials`, `harness_runs`,
`harness_leases`, `harness_task_leases`, `ticket_questions`, `work_tasks` and
`harness_events`. `harness_events.type` accepts `audit.operator` (allowlists in
`HarnessAuditService`/`HarnessEventService` updated; DB type has only length
check). Existing `harness_events` append-only trigger and retention paths apply.

## API contract

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/api/v1/fleet/health` | JWT `member`/`project_admin`/`super_admin` + `DASHBOARD_READ`; project membership for `projectId` (super-admin exempt); global only for super-admin | Query `projectId`, `severity` (`warning|critical`), `kind` (`node_down|runtime_crash_loop|model_verification_failure`), `nodeId`, `runtimeId`, `limit` (1–200) | `{ success: true, data: { generatedAt, scope, thresholds, summary, nodes, runtimes, models, alerts, filters } }` | 400 validation, 401 auth, 403 role/permission/membership, 404 project |
| POST | `/api/v1/harness/runs/:runId/force-clean-restart` | JWT `member`/`project_admin`/`super_admin` + `TICKET_UPDATE`; project membership (super-admin exempt); agents rejected | Body `{ reason: 3–500 chars, confirm: true, idempotencyKey: 8–128 safe chars }`; path UUID | `{ success: true, data: { action: "force_clean_restart", run_id, ticket_id, project_id, runtime_id, previous_status, status, reason, idempotency_key, cleared_leases, cleared_task_leases, work_task_id, work_task_status, work_task_error_code, publish_evidence_preserved, head_sha, pr_url, audit_event_id, idempotent_replay, reconciled } }` | 400 validation, 401 auth, 403 role/permission/membership, 404 run, 409 succeeded (always) or terminal without lease |

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Health query scan too large | Many fleet rows | Truncation flags `summary.truncated` / `alertsTruncated` | Every query `LIMIT max+1`; bounded fetched runtime ids for run aggregation; tests | Narrow project/node/runtime filters |
| Secret/PII in model verification error | Provider error includes key/token | Redaction result and test | `redactText` on error/alert text; tests assert secret absent and `[REDACTED]` present | Rotate credential if needed |
| Cross-tenant fleet leakage | Non-member projectId or global request | Route 403/404 and SQL scope tests | Tenant predicates before `LIMIT`; route scope resolution; tests | None |
| Force restart on a succeeded run / concurrent second operator | Run already succeeded or another operator won | 409 conflict after row lock | `FOR UPDATE` re-check; unconditional succeeded rejection; rollback; tests | Refresh run state |
| Concurrent same-key retry double-mutates | Client retries or two operators share key | Audit dedupe lookup inside run lock | Deterministic audit id + early replay; real-PG race test | None |
| Audit write fails | DB/audit insert error | Error propagated; rollback | Same transaction; rollback test | Retry operator action with new/same key after DB recovers |
| Restart of published run discards evidence | Run has `head_sha`/`pr_url` | Result `publish_evidence_preserved`; reconcile summary | Update never overwrites evidence; normal reconcile promotes/adopts and routes review; tests | Follow review gate |
| Reconcile after commit fails | Ticket row locked/busy/DB blip | Warning log, `reconciled: null` | Transaction already committed; existing reaper reconciles pending terminal runs; test | Reap retry or operator retry/observe |
| Task run stuck | Task lease active | Task lease delete + `work_tasks` reset | Mirror existing reaper attempts rule; task test | Re-dispatch pending task / inspect dead letter |

## Security considerations

- Authentication/authorization: both routes are JWT-only (`verifyToken`); agents
  with X-API-Key get 401. Legacy `user` role JWTs are rejected (403). Fleet
  health requires `DASHBOARD_READ` and operator role; project membership/owner
  check for non-super-admin project scope; global fleet view is super-admin
  only. Force restart requires `TICKET_UPDATE` and operator role plus project
  membership via ticket project; super-admin exempt.
- Input validation: Joi validates query enums/numeric bounds/limit 1–200 and
  body reason length, literal `confirm === true`, safe idempotency key pattern
  8–128; service validates the same and UUID path. Unknown fields are ignored by
  existing `validate` options; no mass assignment.
- Data exposure: fleet queries never select `api_key_encrypted` or token
  columns; model/run error strings are redacted with `redactText` and truncated
  before response/audit; no secrets in audit result.
- Audit and evidence: `audit.operator` rows live in append-only
  `harness_events`; result summary stored in payload; publish evidence, run
  columns and checkpoints are not deleted/overwritten. Agents cannot write
  `audit.*` events (existing guard).
- Gate preservation: force restart never changes review/merge/autonomy/QA/security
  state directly; non-task ticket transitions go through existing
  `reconcileRun`, and published evidence is promoted/adopted through the review
  path. Task work resets mirror existing reaper limits; fix-flow runs stay owned
  by fix completion/recovery.
- Concurrency: row `FOR UPDATE` lock serializes all operators; audit dedupe
  inside the lock; same-key replay returns stored result; audit/update/lease
  changes are one atomic transaction with rollback on any failure.

## Performance

- Fleet health is read-only, typically tiny per tenant but bounded: nodes ≤200,
  runtimes ≤500, models ≤200, alerts ≤200 (filters capped at 200). Run outcome
  aggregation uses `r.runtime_id = ANY($ids)`, the caller's project/tenant
  predicate via `COALESCE(r.project_id, t.project_id)`, and a time window over
  bounded ids; all queries have `LIMIT`. No N+1 per node/runtime.
- Force restart locks one run row and touches only rows keyed by that run/task
  plus one audit insert; bounded and indexed.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Node with `last_seen_at = NULL` active | Alert noise for newly enrolled nodes | Warning severity and explicit message; threshold documented. |
| Runtime has failed runs across multiple projects/tickets | Cross-project false alert or leaked error | Counts per runtime in window within the caller's project/tenant scope; cross-project integration test. |
| Model failed but unused | Warning not critical | Critical only when used by running/pending runtime; still visible. |
| Force restart of dead_letter run | Manual hold removed | Only explicit operator action with confirmation; audit records actor/reason; evidence preserved. |
| Task attempts at/over max_retries | Infinite retry | Reset to `dead_letter` with `RETRY_LIMIT`, mirroring reaper. |
| Endpoint replay after reconcile changed run | Stored result status remains transaction result | Response includes `reconciled` on first call and DB/audit state is durable; audit result is immutable. |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| SQL tenant scoping/limits | Cross-project leakage or unbounded scan | Inspect scope predicates and `LIMIT` tests/integration |
| Redaction | Model error can carry secrets | Integration/unit redaction assertions |
| Force restart transaction/idempotency | Concurrency and partial state | Real-PG same-key/different-key race tests, rollback-on-audit-failure test |
| Gate preservation | Restart could bypass publish/review/QA/fix/autonomy | `reconcileRun` reuse + published-evidence integration test; confirm no direct ticket status edits |
| Authorization | Privilege boundary | Route tests for agent/legacy/role/permission/cross-project |
| Backward compatibility | Existing routes/UI | Full backend/frontend suites, OpenAPI regen check |

## Rollout

1. Deploy backend routes/service (no migration; defaults work with no env
   changes) and frontend panel. Existing flows unchanged; force restart is
   opt-in by explicit operator call, health panel is read-only.
2. Optional tuning: `FLEET_NODE_DOWN_MINUTES` (1–1440, default 10),
   `FLEET_CRASH_LOOP_THRESHOLD` (1–100, default 3),
   `FLEET_CRASH_LOOP_WINDOW_MINUTES` (1–44640, default 60). Invalid or
   out-of-range values fall back to defaults (no clamping); no startup failure.
3. Rollback: revert code/docs; no schema/data rollback needed. Audit events
   remain append-only historical records.
