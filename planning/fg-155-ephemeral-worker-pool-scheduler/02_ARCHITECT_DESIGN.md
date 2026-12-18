# 02 — Design (fg-155)
## Current state
- Worker runtimes are declared per node/section with a required `project`
  (`SupervisorMain`, `RuntimeConfig`), and `AgentConfig` has one project hint;
  `AgentApp` polls backlog/fix queues for that project. Long-lived workers keep
  workspace/cache directories and can be repointed, which is convenient but
  couples worker lifecycle to project longevity.
- `HarnessBudgetService` has project/agent concurrency caps and reservation
  records; `HarnessRunService`/`harness_leases` own durable run leases;
  `fg-54` removed the previous PoolManager but left pool validation/reap
  concepts; `docker-proxy` exists, and agents run with sandbox/workspace
  cleanup rules (`fg-59`). `fg-40` owns intra-ticket task graphs/worktrees.
- No scheduler claims work across projects or creates/destroys a project-bound
  runtime/container per lease.
## Design
### Scheduler (`PoolSchedulerService`)
- Opt-in manager/host service (`POOL_SCHEDULER_ENABLED=false` default,
  `POOL_MAX_WORKERS`, per-project caps from `HarnessBudgetService`, bounded
  tick interval, lease heartbeat/timeout). It uses a `PoolDriver` interface
  with a Docker implementation outside workers; workers never receive the raw
  Docker socket.
- Each tick: list eligible projects/tickets (same eligibility/readiness as
  existing worker pickup), update project demand, atomically claim a bounded
  batch of work into `pool_leases` (`queued → spawning`) with `FOR UPDATE SKIP
  LOCKED`/advisory locks so concurrent ticks cannot double-claim, then spawn
  up to global/per-project capacity respecting budget reservations, kill
  switches, privacy/provider policy and fair-share priority (deficit
  round-robin/oldest-queued tie-break; starvation guard). Release reservations
  on lease failure/cancel/completion.
- Bounded backpressure: cap queued/spawning leases per project/global, cap
  reaping work per tick, emit metrics/events; scheduler restart resumes queued
  leases and reaps stale ones.
### Ephemeral lease/worker lifecycle
- `pool_leases`: `id UUID`, `project_id`, `ticket_id`, `role`, `state`
  (`queued|spawning|running|cleanup|succeeded|failed|cancelled|expired`),
  `model_id`/provider metadata, `container_id`, `workspace_key`, `runtime_id`
  (nullable), `token_hash`/`token_expires_at`, `created/started/heartbeat/
  finished_at`, `error_code`, `cleanup_attempts`, bounded metadata. Additive
  migration + rollback; indexes on state/project/lease age.
- `PoolDriver.spawn(lease)` creates a fresh digest-pinned worker container with
  a unique lease ID, project/ticket/role/model env, new isolated workspace
  volume/tmpfs and sanitized environment; no host binds from other projects, no
  raw Docker socket, non-root/read-only-root where supported, existing
  sandbox/supervisor protections intact. The worker enters **lease mode**:
  authenticates with a short-lived lease token, fetches only that project’s
  repo/budget/role config, processes exactly the assigned ticket (one ticket
  per container), reports heartbeat/result through lease endpoints, then exits.
  Lease mode reuses existing `AgentApp`/`HarnessTicketProcessor`/publish/review/
  fix paths; no backlog polling or cross-project API access.
- Lease token is minted by backend bound to `{lease_id, project_id, ticket_id,
  role}` with short TTL and rotated/revoked on cleanup; middleware authenticates
  it as a running ephemeral worker for that lease/project only. Credentials are
  fetched from the existing backend repo/config broker per lease; never baked
  into image or persisted in logs. On terminal state (`succeeded/failed/
  cancelled/expired`) or timeout, driver stops/removes container, destroys
  workspace/volumes/temp dirs, revokes token, clears runtime/lease references,
  releases budget, emits redacted event; cleanup failure retries bounded and
  surfaces alert/reap state.
- Reaper runs at startup + periodic tick to remove containers/volumes/workspaces
  labeled with stale/terminated leases, marks leases expired/cancelled, releases
  reservations and deletes temp roots; graceful shutdown stops spawning and
  cleans active leases. Existing fixed-runtime workers are untouched when pool
  mode is off.
### Isolation/security model
- One project/one ticket per container/lease; fresh workspace, HOME, cache and
  temp dir per lease (no cross-project or cross-lease writable volume); no
  reused runtime/cache by default. Container labels include lease/project for
  scoped cleanup only; no broad host prune. Environment is an allowlist; only
  lease token/project/ticket/role/model metadata plus existing sanitized vars.
- Lease token is non-forgeable, TTL-bounded and checked server-side for
  project/ticket/role; worker API probes to other projects/tickets return 403.
  Sentinels/token/prompt values do not appear in events, logs, DB metadata or
  workspace after cleanup; audit rows are append-only/bounded.
- `fg-42` privacy/local-only policy and `fg-38` budget reservation are enforced
  before spawn and during lease auth; `fg-59` storage cleanup rules apply to
  workspace roots and disk budgets.
## Failure modes and recovery
| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Double-claimed/double-spawned ticket | Concurrent scheduler tick | Atomic lease claim/lock + idempotent spawn state tests | Resolve conflicting lease, reap duplicate |
| Worker/container crashes mid-run | Heartbeat/lease timeout | Mark expired, reaper removes container/volume/token, release ticket/budget, retry per policy | Inspect lease events; requeue/stop project |
| Spawn or cleanup fails halfway | Driver error/cleanup attempts | Durable lease state, retries + orphan labels, startup reaper; never reuse dirty worker | Run reaper/cleanup command; triage driver |
| Cross-project secret/workspace leak | Isolation probe/sentinel scan/logs | Fresh volumes/HOME/cache, project-scoped token, env allowlist, no shared mounts/socket; tests | Kill scheduler/leases, rotate exposed credential, audit events |
| Scheduler crash/restart | Lease heartbeat/stale state | Resume queued leases, reap spawning/running expired, bounded state recovery | Restart scheduler; monitor queue/reap metrics |
| Disk/container exhaustion | Capacity counts/disk checks | Global/per-project caps, `fg-59` cleanup checks, reject spawn on budget/disk pressure | Raise limits or clean pool roots |
| One project starves others | Fair-share/queue age metrics | Deficit round-robin/priority with starvation guard tests | Adjust project weights/caps (`D6`) |
| Kill switch during lease | Policy check before tick/spawn/auth | Stop spawning, cancel queued, terminate active leases via existing kill-switch hooks | Keep switch on while investigating |
## Security considerations
- **Ephemeral by default:** one project/one ticket per worker container/runtime identity; fresh workspace/HOME/cache/temp; destroyed after completion/failure/timeout/cancel/crash reaping; no cross-project persistent volumes or reuse.
- Workers never receive the raw host Docker socket, host secrets or another project’s repo token; only a short-lived lease-scoped revocable credential checked against lease state. Scheduler cleanup is label-scoped; never broad Docker/Jenkins/host pruning.
- Images are digest-pinned, run non-root with bounded CPU/memory/PIDs/disk/no-file/tmpfs where supported and keep supervisor/sandbox protections; logs/events/errors/audit are redacted/bounded and secrets never enter argv, image, labels or metadata.
- Lease creation/cleanup/expiry, auth denials and budget/kill-switch decisions are audited; authorization tests cover forged/expired/revoked tokens and cross-project ticket/repo access while fixed-runtime auth stays unchanged.
## Review focus
- Atomic claim/no duplicate spawn, strict ephemeral cleanup on every terminal
  path and crash reaper, cross-project filesystem/env/credential isolation,
  lease-token TTL/revocation/auth middleware, fair-share/caps/budget/kill-switch,
  fixed-runtime compatibility and deployment safety.
## Rollout
Keep `POOL_SCHEDULER_ENABLED=false` and run scheduler unit/driver tests with a
fake driver; in an operator-approved local environment exercise a disposable
two-project fixture to prove separate containers/workspaces/tokens, cleanup and
fair scheduling, then canary a small `POOL_MAX_WORKERS`. Rollback: disable
scheduler, reap/stop active pool leases/containers/volumes, revert code and run
additive migration rollback; existing fixed-runtime nodes remain the fallback.
