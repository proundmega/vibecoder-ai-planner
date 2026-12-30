# 03 — Implementation (fg-155)

## Plan

1. Add additive `pool_leases` migration/rollback and lease-token auth/contracts;
   implement `PoolSchedulerService` claim/fair-share/caps/budget/kill-switch
   with fake driver tests — verify `poolScheduler.test.js`,
   `poolLeaseAuth.test.js`, `poolLeaseMigration.test.js`.
2. Implement Docker `PoolDriver` lifecycle/ephemeral workspace/cleanup/reaper
   and lease-mode agent single-ticket execution; verify driver lifecycle,
   crash/orphan cleanup, cross-project isolation and sentinel tests.
3. Integrate scheduler status/events with `fg-153` observability and fixed-mode
   compatibility, run live disposable two-project docker isolation smoke and
   full backend/agent/frontend suites/build/deployment config checks.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/*_pool_leases.sql` + rollback | CREATE | Additive pool lease state/token metadata/indexes. |
| `backend/src/migrations/apply.js` | MODIFY | Register additive pool lease migration in array order. |
| `backend/src/services/PoolSchedulerService.js` | CREATE | Fair-share work selection, caps/budget/kill-switch admission and lease claiming. |
| `backend/src/services/PoolConfig.js`, `PoolLeaseService.js`, `DockerPoolDriver.js` | CREATE | Opt-in bounded config, short-lived revocable lease tokens/heartbeat/result, and labeled ephemeral Docker worker spawn/cleanup. |
| `backend/src/services/PoolReaperService.js` | CREATE | Startup/periodic lease expiry, kill-switch cancel, bounded cleanup retry and label-scoped orphan cleanup. |
| `backend/src/middleware/leaseAuth.js`, `backend/src/api/pool.js`, `backend/src/api/v1/index.js` | CREATE/MODIFY | Short-lived lease-token auth and scheduler/lease/reap status endpoints. |
| `agent/src/main/java/com/vibecode/agent/AgentApp.java`, `agent/src/main/java/com/vibecode/agent/config/AgentConfig.java`, `agent/src/main/java/com/vibecode/agent/service/ApiService.java`, `agent/src/main/java/com/vibecode/agent/service/TicketWorker.java`, `agent/src/main/java/com/vibecode/agent/harness/HarnessTicketProcessor.java` | MODIFY | Lease bootstrap/single-ticket mode: authenticate by lease, fetch only the assigned ticket, report outcome/heartbeat/result through lease endpoints and exit; fresh `/repos` lease volume is injected per container (no persistent workspace reuse); fixed supervisor mode unchanged. |
| `backend/src/__tests__/poolLeaseMigration.test.js`, `poolLeaseAuth.test.js`, `poolScheduler.test.js`, `poolTicketReservation.test.js`, `poolDriver.test.js`, `poolReaper.test.js`, `poolDeploymentConfig.test.js` | CREATE | FR1–FR4/NFR1–NFR3 coverage with fake Docker driver, fixed-runtime pickup exclusion, and deployment/compose/digest-pin/network checks. |
| `agent/src/test/java/com/vibecode/agent/AgentAppPoolLeaseTest.java` | CREATE | Lease-mode ticket/project scope, no backlog polling, heartbeat/exit. |
| `.env.example`, `docker-compose.yml`, `backend/src/services/PortfolioService.js`, `frontend/src/components/PortfolioProjectCard.vue`, `frontend/src/api/portfolio.ts` and tests, OpenAPI/generated client artifacts | MODIFY | Opt-in pool env + dedicated `pool-workers` network, `fg-153` lease indicators, and regenerated `/pool` contracts; no fixed-mode break. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/poolScheduler.test.js`, `backend/src/__tests__/poolTicketReservation.test.js` | Fair-share/priority/no starvation across projects; global/per-project caps, budgets, privacy, kill switches; atomic/idempotent claim; fixed-runtime pickup cannot steal an active pool-lease reservation (own lease runtime may pick up) | `cd backend && npm test -- poolScheduler.test.js poolTicketReservation.test.js` |
| FR2 | Backend unit + Java | `backend/src/__tests__/poolDriver.test.js`, `backend/src/__tests__/poolReaper.test.js`, `agent/src/test/java/com/vibecode/agent/AgentAppPoolLeaseTest.java` | Spawn→run→cleanup success/failure/timeout/cancel; token revoke/workspace/volume cleanup; orphan reaper; single ticket/lease | `cd backend && npm test -- poolDriver.test.js poolReaper.test.js` `cd agent && mvn -B test` |
| FR3 | Backend + Agent | `backend/src/__tests__/poolLeaseAuth.test.js`, `backend/src/__tests__/poolDriver.test.js`, `agent/src/test/java/com/vibecode/agent/AgentAppPoolLeaseTest.java` | Two leases have disjoint mounts/env/HOME/cache/tokens; cross-project/ticket probes 403; token/secret sentinels absent; workspace gone after cleanup; live disposable two-project docker smoke is recorded in rollout evidence | `cd backend && npm test -- poolLeaseAuth.test.js poolDriver.test.js` `cd agent && mvn -B test` |
| FR4 | Backend + Agent + regressions | `backend/src/__tests__/poolScheduler.test.js`, `backend/src/__tests__/mergeService.test.js`, `backend/src/__tests__/reviewGateService.test.js`, `agent/src/test/java/com/vibecode/agent/AgentAppPoolLeaseTest.java`, `agent/src/test/java/com/vibecode/agent/supervisor/RuntimeConfigTest.java` | Existing publish/review/fix/merge gates unchanged; reservations released; pool off keeps fixed supervisor behavior; pool events token-free | `cd backend && npm test -- poolScheduler.test.js mergeService.test.js reviewGateService.test.js` `cd agent && mvn -B test` |
| NFR1 | Security + config | `backend/src/__tests__/poolLeaseAuth.test.js`, `backend/src/__tests__/poolDriver.test.js`, `backend/src/__tests__/poolDeploymentConfig.test.js`, `backend/src/__tests__/poolTicketReservation.test.js` | Forged/expired/revoked lease tokens denied; wide project work queues denied; no host Docker socket/shared hosts; non-root/sanitized env; digest pin/config assertions; sentinel scan | `cd backend && npm test -- poolLeaseAuth.test.js poolDriver.test.js poolDeploymentConfig.test.js poolTicketReservation.test.js` |
| NFR2 | Backend unit | `backend/src/__tests__/poolScheduler.test.js`, `backend/src/__tests__/poolDriver.test.js`, `backend/src/__tests__/poolReaper.test.js`, `backend/src/__tests__/poolTicketReservation.test.js` | Crash/timeout/kill-switch/shutdown/disabled-start cleanup, spawn-conflict state guard, no duplicate/fixed-runtime pickup, bounded queue/reap/capacity behavior | `cd backend && npm test -- poolScheduler.test.js poolDriver.test.js poolReaper.test.js poolTicketReservation.test.js` |
| NFR3 | Migration + full suites + config | `backend/src/__tests__/poolLeaseMigration.test.js`, `backend/src/__tests__/poolDeploymentConfig.test.js`, `backend/src/__tests__/poolScheduler.test.js`, `frontend/src/__tests__/api-contract.test.ts` | Additive rollback safe; pool off default compatibility; event/metric fields redacted; compose/env/deployment checks pass; full suites/lint/typecheck/build pass | `bash scripts/verify-local.sh` `cd frontend && npm test -- --run api-contract.test.ts` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent implementation review | 6 blocking: append-only event FKs broke deletes; lease tokens could enumerate project-wide ticket/fix/eval queues; worker reported succeeded on pickup/readiness/run failure; disabling scheduler stranded active leases; pool claim could race fixed-runtime pickup; heartbeat extended token TTL without bound | Fixed in `abe6c592`: removed event FKs and added retention purge guard; denied lease tokens on project-wide work queues; explicit harness outcome tracking with failed result codes; disabled-start/stop cleanup path; atomic pool-lease pickup exclusion (only lease runtime may pick up); fixed token TTL + bounded lease lifetime; also addressed admission audit throttling, lease quarantine on policy denial, ephemeral node revocation, non-root user validation, digest-only fail-closed default, priority ordering, expected-state spawn guard and dedicated worker network | Re-reviewed: all 6 code findings resolved; planning Results/matrix inconsistency corrected in `docs(fg-155)` follow-up |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-18 | `abe6c592` | `bash scripts/verify-local.sh` passed: backend 256 suites / 3520 tests with coverage, frontend 87 files / 828 tests with coverage, lint/typecheck/build, API contract, generated artifacts, planning checks, agent 1629 tests (10 skipped); `node planning/verify-matrix.js --suite fg-155 --timeout 900` 7/7 passed; migration 092 apply/rollback pilot PostgreSQL transaction check passed (tables absent after rollback); live disposable two-project Docker isolation smoke passed (projects 10/20, leases aaaa/bbbb; distinct containers/volumes, no bind/Docker socket, readonly rootfs, non-root 100:101, CapDrop ALL, no-new-privileges, own token only, distinct project env, labels token-free, no host sentinel; containers/volumes absent after cleanup) | Implementation PR #605 in review; full local verification, matrix and live isolation smoke passed after review fixes |
| 2026-12-30 | `8fc73709` | Merge evidence: PR #605 merged as `8fc73709`; existing verification evidence above retained; no new test run recorded | Merged (PR #605); suite moved to `DONE/` and index labels reconciled |
