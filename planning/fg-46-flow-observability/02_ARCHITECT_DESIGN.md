# 02 — Architect Design (fg-46)

**Priority:** P2

## Current state

- `/metrics` (root) serves Prometheus process/DB-pool metrics and keeps its
  optional `X-Metrics-Token` scrape auth; there is no read-only flow API.
- `tickets.status` is the only field written by pickup/status transitions;
  `phase`/`ticket_phases` are history only. `ready_at`, `plan_approved_at` and
  waiver expiry come from fg-45.
- Existing tables consumed read-only: `tickets`, `approval_requests`,
  `pool_leases`, `agent_runtimes`, `agent_node_grants`, `usage_logs`,
  `ticket_review_attempts`, `ticket_review_findings`, `ticket_fix_requests`,
  `harness_runs`, `harness_checkpoints`, `merge_queue`, `qa_verifications`,
  `work_tasks`, `ticket_readiness_events`.
- `HarnessDashboardService` already provides run/cost/replay views but no
  ticket stage/queue/WIP/bottleneck model. `ProjectAccessService` (fg-45) is
  the existing project-membership helper.

## Design summary

```
tickets (keyset scan, live) + approval_requests pending flag
  -> FlowMetricsService.deriveStage (JS only) -> stage counts/ages/WIP/done
optional read-only aggregate queries (each 42P01/42703 -> null):
  merge_queue, usage_logs, pool_leases + agent_runtimes,
  ticket_review_attempts/findings, ticket_fix_requests,
  harness_runs/checkpoints, qa_verifications, work_tasks,
  ticket_readiness_events, host statfs
  -> GET /api/v1/metrics/flow (JWT + DASHBOARD_READ + membership)
  -> FlowObservability.vue (/flow)
```

## Stage model

`deriveStage(ticket, latestApproval, now)` returns `{ stage, substate }` from
`deriveStageDetail` (single implementation; SQL never re-derives stages).
First match wins:

1. `status='done'` -> `done` (substate `merged` if `pr_state='merged'`).
2. `review_state IN ('changes_requested','fixing')` -> `in_progress` (`fix`).
3. pending approval row/flag -> `human_approval`.
4. `status='review'` -> `review`.
5. `status='in_progress'` -> `in_progress`.
6. `status='backlog'` + `assigned_runtime_id IS NOT NULL` -> `assigned`.
7. `status='backlog'` + `ready_at` + (no override expiry or expiry > now) ->
   `ready` (`waiver` when an override expiry is active).
8. `status='backlog'` + `plan_approved_at` -> `planning` (`approval_recorded`).
9. `status='backlog'` + planning status in `template_selected|in_progress|review`
   or phase in `planning|plan_approved` -> `planning`.
10. otherwise -> `backlog`.

The API aggregates `assigned` into the `in_progress` summary card and exposes
`stageSubstates.assigned`/`fixing`/`approvalRecorded`/`merged`. Unknown status
values fall back to `backlog` so tickets never disappear.

## Endpoint contract

`GET /api/v1/metrics/flow?projectId=<id>&window=24h|7d|30d|90d` (default `7d`),
under the existing `/api/v1` router (`router.use('/metrics', flowMetricsRouter)`)
because `/metrics` root is the Prometheus scrape.

Response `{ success:true, data: FlowMetrics }` (camelCase service payload):

- `generatedAt`, `projectId` (number|null), `scope` (`project|global`),
  `window`, `truncated`, `sampleSize`, `truncatedAt`, `ageBasis:'updated_at'`,
  `ageApproximate:true`.
- `stages[]`: `{ stage, count, p50AgeSeconds, p95AgeSeconds, oldest:{ticketId,
  ageSeconds, updatedAt}|null }` in fixed order; counts reconcile with live
  scanned tickets (`deleted_at IS NULL`).
- `stageSubstates`, `wip`, `doneLast7d`, `doneInWindow`, `donePerDay`,
  `doneApproximate`.
- `mergeKnown`, `merge` (nullable: `mergedCount`, `avgMergeTimeSeconds`,
  `conflictCount`, `conflictRate`, `stalePrs`, `staleQueued`,
  `timeToApprovalSeconds: null`).
- `agents` (`busy` from running leases, `starting` from queued/spawning leases,
  `capacity` from active runtime concurrency, `idle = max(0, capacity - busy -
  starting)`), `providers` (`tokens`, `inputTokens`, `outputTokens`, `costUsd`,
  `requests`, `latency:null`, `errors:null`, bounded `models`),
  `review` (nullable counts/rate/findings/fixRounds/escalations).
- `harness` (nullable runs/successRate/duration plus step durations map;
  `claim` null because queue wait is not instrumented), `qa` (nullable verdict
  counts), `judge: null`, `tasks` (nullable status counts), `storage`
  (nullable diskFreeBytes/inodesFree), `readiness` (nullable blocked/events/
  topCodes).

### Auth and validation

`rejectMetricsToken` rejects a configured `METRICS_TOKEN` in Authorization or
`X-Metrics-Token`, then `verifyToken` + `requireAnyPermission('DASHBOARD_READ')`
+ Joi query validator run. Project scope calls
`ProjectAccessService.assertProjectMember(actorUserId(req.user), projectId,
{ role })` (agent credentials carry the owner in `userId`). Global scope skips
membership only for `role === 'super_admin'`; all other roles get 403. The
Prometheus `/metrics` route is unchanged.

### Query/cap behavior

Live tickets are fetched with keyset pagination (`ORDER BY id`, page size 2000,
`deleted_at IS NULL`) until exhausted or `FLOW_MAX_SCAN_TICKETS` (default 50000)
is reached; once the remaining budget fits in a page, one extra probe row is
fetched so an exact-multiple cap still reports `truncated:true` with
`truncatedAt` and `sampleSize`. Stage derivation and age percentiles run over
the same sample.
Optional aggregates use parameterized SQL with project filters where scoped;
`42P01` (undefined table) and `42703` (undefined column) are caught per optional
query and mapped to null. Done timestamps
use `merge_queue.merged_at` when present, else `updated_at` (approximate flagged).
Payloads are cached per scope/window for `FLOW_CACHE_TTL_SECONDS` (default 30,
0 disables). No raw rows/titles/descriptions/prompts/messages are selected.

### Frontend

`frontend/src/api/flowMetrics.ts` provides typed `getFlowMetrics(projectId,
window)` (omits `projectId` for global) and `FlowObservability.vue` is mounted at
`/flow` (auth + `DASHBOARD_READ`), linked from the nav and ProjectDetail quick
links. The view fetches accessible projects, defaults to `global` only for
super_admin (otherwise first project), highlights the active stage with the
largest `count * max(p95Age, oldestAge)` as Bottleneck, and renders loading,
empty, error, truncated and per-section not-instrumented states without raw
JSON. It refreshes every 30s by default; background refreshes keep the current
data visible, and selection/window changes use a request token so stale
responses cannot overwrite the newly selected scope.

## Failure modes and recovery

| Failure | Detection | Behavior / recovery |
|---|---|---|
| Optional table/column missing (`42P01`/`42703`) or old schema | Per-query optional wrapper | Section fields become `null`; UI shows Not instrumented; no 500 |
| Invalid `projectId`/`window` | Joi validator | 400 `VALIDATION_ERROR` before DB/membership queries |
| Non-member or missing JWT/permission | Middleware/membership helper | 403/401 standard envelope; global non-super_admin 403 |
| Large project exceeds scan cap | Extra row fetched in keyset loop | `truncated:true`, bounded memory/time; UI warns with sample/cursor |
| `statfs` throws on host | `queryStorage` try/catch | `storage:null`; UI not-instrumented |
| Merge queue absent or empty | `to_regclass` existence probe + optional query | `mergeKnown:false`/`merge:null`; no wrong zero |
| Concurrent request burst | 30s cache per scope/window, `no-store` response header | Reuses computed payload; cache TTL 0 disables |
| Frontend API failure | Store error | Error banner with message, refresh retry; no crash |

## Security considerations

- User JWT + `DASHBOARD_READ` only; `METRICS_TOKEN` is rejected before JWT
  verification and remains scoped to `/metrics` scrape.
- Project scope always runs `ProjectAccessService`; global requires explicit
  `super_admin`. Membership is checked before the service reads data.
- Read-only parameterized SQL; no dynamic SQL fragments from input; no writes,
  migrations or external calls; `statfs` path is never returned.
- Payload is an allow-listed aggregate projection; no titles, descriptions,
  prompts, source content, QA summaries/evidence, review finding messages, fix
  feedback or raw JSON. Top readiness codes are sanitized and model labels are
  redacted/bounded.
- Response has `Cache-Control: no-store`; server cache key is scope/window only
  and is process-local (no user data mixed across scopes).
