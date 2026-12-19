# 03 — Implementation (fg-40)

## Plan

1. Add additive migration `095_work_orchestration.sql` + rollback and pure
   plan/DAG/handoff validation/conflict services; add plan/task/handoff/status
   routes and authorization tests — verify `workPlanService.test.js`,
   `workGraphValidation.test.js`, `workRoutes.test.js`, migration/rollback tests.
2. Add task-aware `WorkOrchestratorService` (advisory-locked claims, ordering,
   parallelism, scopes, retries/recovery, budgets) and extend `PoolLeaseService`/
   `HarnessRunService` with optional task ids; verify `workOrchestrator.test.js`,
   pool/run compatibility tests.
3. Add agent task-mode execution (branch/base/task scope, read-only roles,
   sandbox verification, validated handoff) and backend `WorkIntegrationService`
   (dependency-ordered integration, runtime diff overlap checks, combined
   verification) while preserving existing review/merge/autonomy gates; run full
   suites, agent tests, migration/rollback and planning checks.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/095_work_orchestration.sql` + rollback | CREATE | Add `work_plans`/`work_tasks`/append-only `work_task_handoffs`, nullable `work_task_id` on `pool_leases`/`harness_runs`, split active unique indexes. |
| `backend/src/migrations/apply.js` | MODIFY | Register migration after `094` in array order. |
| `backend/src/services/WorkPlanService.js`, `WorkGraphService.js`, `WorkHandoffService.js`, `WorkConflictService.js` | CREATE | Bounded DAG/scope/budget/handoff validation, plan version/approval state, checksum/redaction, path overlap detection. |
| `backend/src/services/WorkOrchestratorService.js`, `WorkIntegrationService.js` | CREATE | Task scheduler/claims/retries/recovery, task-scoped leases/runs, dependency-ordered integration, combined verification and escalation. |
| `backend/src/services/PoolLeaseService.js`, `HarnessRunService.js` | MODIFY | Optional `work_task_id` in leases/runs and compatibility with taskless active uniqueness/reaping. |
| `backend/src/api/work.js`, `backend/src/api/v1/index.js`, `backend/src/validators/work.js`, `backend/src/middleware/leaseAuth.js`/`agentRole.js` | CREATE/MODIFY | Plan/task/handoff/status routes, human plan approval, lease/runtime task binding and scope guards. |
| `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/**` | MODIFY | Regenerated contracts/client for new bounded work routes. |
| `agent/src/main/java/com/vibecode/agent/config/AgentConfig.java`, `AgentApp.java`, `service/WorkspaceManager.java`, `harness/HarnessTicketProcessor.java` + task/handoff classes | MODIFY/CREATE | Optional task mode: task id/branch/base SHA/write scope, read-only planner/reviewer, sandbox verification, validated handoff submission; taskless loop unchanged. |
| `backend/src/__tests__/workPlanService.test.js`, `workGraphValidation.test.js`, `workRoutes.test.js`, `workConflictService.test.js`, `workOrchestrator.test.js`, `workIntegrationService.test.js`, `workMigration.test.js`, `workBudgetFailure.test.js` | CREATE | FR1–FR10/NFR1–NFR3 unit/route/migration/concurrency/budget/regression coverage. |
| `agent/src/test/java/com/vibecode/agent/.../WorkTaskModeTest.java`, `WorkHandoffTest.java`, `WorkTaskIsolationTest.java` | CREATE/MODIFY | Task branch/scope, read-only roles, handoff validation/redaction, taskless compatibility and isolation tests. |
| `planning/fg-40-multi-agent-orchestration/05_RUNBOOK.md` | CREATE | Operator rollout/health/recovery/rollback procedure for opt-in orchestration. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend + Agent | `backend/src/__tests__/workRoutes.test.js`, `workPlanService.test.js`, `agent/src/test/java/com/vibecode/agent/.../WorkTaskModeTest.java` | Role mapping/enforcement, read-only planner/reviewer, worker scope-only writes, integrator/merger exclusions | `cd backend && npm test -- workRoutes.test.js workPlanService.test.js` + `cd agent && mvn -B test` |
| FR2 | Backend | `backend/src/__tests__/workPlanService.test.js`, `workGraphValidation.test.js`, `workRoutes.test.js` | DAG bounds/cycles/missing deps/invalid roles/scopes, plan version/approval/checksum, project/ticket scoping | `cd backend && npm test -- workPlanService.test.js workGraphValidation.test.js workRoutes.test.js` |
| FR3 | Backend + Agent | `backend/src/__tests__/workOrchestrator.test.js`, `poolLeases.test.js` (or pool suite), `workMigration.test.js`, `agent/src/test/java/com/vibecode/agent/.../WorkTaskIsolationTest.java` | One task per fresh lease/workspace/branch/token, parallel non-interference, taskless compatibility/index split | `cd backend && npm test -- workOrchestrator.test.js workMigration.test.js` + `cd agent && mvn -B test` |
| FR4 | Backend + Agent | `backend/src/__tests__/workPlanService.test.js`, `workHandoffService` coverage, `agent/src/test/java/com/vibecode/agent/.../WorkHandoffTest.java` | Version/checksum/schema validation, malformed/oversize/secret rejection, dependent context curation | `cd backend && npm test -- workPlanService.test.js` + `cd agent && mvn -B test` |
| FR5 | Backend | `backend/src/__tests__/workOrchestrator.test.js` | Topological/priority/fairness order, parallel caps, idempotent claim, bounded retries, disabled/default off, crash recovery | `cd backend && npm test -- workOrchestrator.test.js` |
| FR6 | Backend + Agent | `backend/src/__tests__/workConflictService.test.js`, `workIntegrationService.test.js`, `workOrchestrator.test.js` | Scope normalization/overlap serialization, traversal rejection, runtime diff overlap detection/escalation | `cd backend && npm test -- workConflictService.test.js workIntegrationService.test.js workOrchestrator.test.js` |
| FR7 | Backend + Agent | `backend/src/__tests__/workIntegrationService.test.js`, `workOrchestrator.test.js`, `agent/.../WorkTaskModeTest.java` | Task sandbox verification, failed task blocks integration, combined verification once, evidence recorded | `cd backend && npm test -- workIntegrationService.test.js workOrchestrator.test.js` + `cd agent && mvn -B test` |
| FR8 | Backend | `backend/src/__tests__/workBudgetFailure.test.js`, `workOrchestrator.test.js` | Task/project budget caps, breach stops publish/spend, completed tasks preserved, human re-plan/retry | `cd backend && npm test -- workBudgetFailure.test.js workOrchestrator.test.js` |
| FR9 | Backend + regression | `backend/src/__tests__/workRoutes.test.js`, `workPlanService.test.js`, `workIntegrationService.test.js`, `autonomy*.test.js`, `mergeQueueService.test.js` | Human-only plan approve, baseline/risky escalation, agents cannot approve/waive/merge, existing review/merge/autonomy gates unchanged | `cd backend && npm test -- workRoutes.test.js workPlanService.test.js workIntegrationService.test.js autonomyMergeActor.test.js mergeQueueService.test.js` |
| FR10 | Backend + Agent | `backend/src/__tests__/workOrchestrator.test.js`, `workIntegrationService.test.js`, `agent/.../WorkTaskModeTest.java` | Failed task blocks dependents only, siblings preserved, bounded retry/dead-letter, partial recovery/status | `cd backend && npm test -- workOrchestrator.test.js workIntegrationService.test.js` + `cd agent && mvn -B test` |
| NFR1 | Backend + Agent + security | `backend/src/__tests__/workRoutes.test.js`, `workConflictService.test.js`, `workPlanService.test.js`, `agent/.../WorkTaskIsolationTest.java` | Cross-project/task denial, path/symlink/traversal rejection, token/prompt sentinels absent, sandbox/actor gates preserved | `cd backend && npm test -- workRoutes.test.js workConflictService.test.js workPlanService.test.js` + `cd agent && mvn -B test` |
| NFR2 | Backend | `backend/src/__tests__/workOrchestrator.test.js`, `workMigration.test.js`, `workIntegrationService.test.js` | Atomic claims/duplicate ticks, crash/lease-expiry recovery, deterministic ordering, bounded queries/payloads/audit | `cd backend && npm test -- workOrchestrator.test.js workMigration.test.js workIntegrationService.test.js` |
| NFR3 | Migration + full suites | `backend/src/__tests__/workMigration.test.js`, `frontend/src/__tests__/api-contract.test.ts` | Additive rollback safe, taskless/default-off compatibility, generated API contract, full suites/lint/typecheck/build | `bash scripts/verify-local.sh` `cd frontend && npm test -- --run api-contract.test.ts` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent planning refresh review | pending | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | Planning refresh; implementation not started |
