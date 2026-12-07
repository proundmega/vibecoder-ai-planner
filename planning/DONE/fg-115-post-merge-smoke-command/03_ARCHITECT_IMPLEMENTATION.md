# 03 — Implementation (fg-115)

> Light suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Setting + migration** — migration 078 adds the project command/timeout and
   the `merge_smoke_jobs` queue; model/service/controller/validator expose it.
2. **Queue + verifier** — the verifier enqueues one job after green checks and
   the deploy gate, then maps passed/failed/timed-out jobs to verification.
3. **Agent worker** — `MergeSmokeProcessor` claims a job, clones the exact
   merge commit (even if the base branch moved), runs the command in the
   existing sandbox and reports; never publishes.
4. **Tests + docs** — project, service, route and agent coverage; full suites.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/078_post_merge_smoke.sql` | CREATE | project setting + job queue + rollback |
| `backend/src/migrations/078_post_merge_smoke_rollback.sql` | CREATE | rollback |
| `backend/src/migrations/apply.js` | MODIFY | register 078 |
| `backend/src/models/project.js`, `ProjectService.js`, `projectController.js`, `validators/projects.js` | MODIFY | command/timeout setting |
| `backend/src/services/MergeSmokeService.js` | CREATE | enqueue/claim/finish queue |
| `backend/src/api/mergeSmoke.js`, `backend/src/api/v1/index.js` | CREATE/MODIFY | agent claim/finish routes |
| `backend/src/services/PostMergeVerificationService.js` | MODIFY | enqueue/read smoke jobs and map outcomes |
| `agent/.../MergeSmokeJob.java`, `MergeSmokeProcessor.java`, `ApiService.java`, `AgentApp.java` | CREATE/MODIFY | claim, run, report and poll |
| `agent/.../service/WorkspaceManager.java` | MODIFY | `cloneAtCommit`: detached checkout when the merge commit is an ancestor of the moved base branch |
| backend tests | MODIFY/CREATE | project, service, queue |
| `agent/.../MergeSmokeProcessorTest.java` | CREATE | success/failure/timeout/no-base/claim |
| `planning/fg-115-post-merge-smoke-command/*` | MODIFY | This suite |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md`, `planning/THREE_WORKER_PLANS.md` | MODIFY | Index/status/overage |

No auth, frontend or existing-data migration.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `projectService.test.js`, `validation.test.js`, `projectModel.test.js`, `projectControllerSmoke.test.js` | command set/clear, timeout bounds, control-character rejection, controller plumbing | `cd backend && npx jest src/__tests__/projectService.test.js src/__tests__/validation.test.js src/__tests__/projectModel.test.js src/__tests__/projectControllerSmoke.test.js --runInBand` |
| FR2 | Agent unit | `MergeSmokeProcessorTest`, `MergeSmokeJobContractTest`, `WorkspaceManagerTest` | camelCase payload, docker-only fail closed, one clone+command deadline, moved base branch checkout, unreachable commit rejection, timeout, no publish, sandbox-unavailable | `cd agent && mvn -q -Dtest=WorkspaceManagerTest,MergeSmokeProcessorTest,MergeSmokeJobContractTest test` |
| FR3 | Backend unit/route | `postMergeVerificationService.test.js`, `mergeSmokeService.test.js`, `mergeSmokeRoute.test.js` | enqueue/wait, passed, `VERIFY_SMOKE_FAILED`, `VERIFY_SMOKE_TIMEOUT`, no-agent-before-deadline expiry, null base branch skipped, claim/finish auth/scope/invalid status | `cd backend && npx jest src/__tests__/postMergeVerificationService.test.js src/__tests__/mergeSmokeService.test.js src/__tests__/mergeSmokeRoute.test.js --runInBand` |
| NFR1 | Both | existing suites + route/contract | blank setting unchanged; output/error redacted; idempotent finish; route-project scope; host mode refused | `cd backend && npx jest src/__tests__/mergeSmokeRoute.test.js src/__tests__/mergeSmokeService.test.js --runInBand && cd agent && mvn -q test` |

## Verification commands

```bash
cd backend && npx jest src/__tests__/postMergeVerificationService.test.js src/__tests__/mergeSmokeService.test.js src/__tests__/mergeSmokeRoute.test.js src/__tests__/projectModel.test.js src/__tests__/projectService.test.js src/__tests__/validation.test.js src/__tests__/projectControllerSmoke.test.js src/__tests__/agentProjectScopeWiring.test.js --runInBand
cd agent && mvn -q -Dtest=WorkspaceManagerTest,MergeSmokeProcessorTest,MergeSmokeJobContractTest test
cd backend && npm test
cd agent && mvn -q test
cd backend && npm run lint
```

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-06 | `73ab16e7` | Backend full 2924; targeted 135; agent full 1349 (10 skipped); targeted 6; lint 0 errors | FR1–FR3/NFR1 implemented: the setting is validated, the verifier queues one job after checks/deploy, the agent runs the command at the merge commit in the sandbox, and passed/failed/timed-out results map to verification outcomes. No auth/frontend/existing-data change. |
| 2026-12-06 | `c0b705b3`, `60333290` | Backend full 2943; targeted 161; agent full 1355 (10 skipped); targeted 12; lint 0 errors | Review round 1: the backend/agent payload is camelCase with a contract test; host mode is refused before claim; clone+command share one deadline; claims require a pending verification and queued jobs expire on verifier timeout; finish is scoped to the route project and keeps a null exit code; merged current master. Route/controller/contract/deadline/host tests added; a missing sandbox runner is refused. |
| 2026-12-06 | `4473de4f` | Backend full 2950; targeted 162; agent full 1357 (10 skipped); targeted 151; lint 0 errors | Review round 2: `WorkspaceManager.cloneAtCommit` checks out the recorded merge commit when the base branch has moved past it and rejects an unreachable commit; `smokeGate` skips a legacy row with no base branch instead of opening a false incident. Merged latest master (`74f601a9`, planning 15 suites). |
| 2026-12-06 | `53965308` (round-2 docs head; Jenkins #6) | Backend full 2950; targeted 162; agent full 1357 (10 skipped); targeted 151; lint 0 errors | Round-2 docs head before the final evidence row; Jenkins PR-460 #6 SUCCESS. |
| 2026-12-06 | `bdf140aa` (final reviewed head; Jenkins #7) | Backend full 2950; targeted 162; agent full 1357 (10 skipped); targeted 151; lint 0 errors | Final reviewed head for the moved-base clone and null-base guard; Jenkins PR-460 #7 SUCCESS. |
| 2026-12-06 | merged `93cfe2f8` | Backend full 2950; targeted 162; agent full 1357 (10 skipped); targeted 151; lint 0 errors | Merged as #460; closes the fg-36 D13 smoke-command half. fg-115 D1 (per-environment), D2 (frontend editor) and D3 (profile-aware sandbox) remain deferred. |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None. Planned as the agent-boundary half of fg-36 D13. | — | — |
| 1 | reviewer | Payload mismatch (snake_case vs camelCase); host-mode execution; clone+command double timeout vs lease; verifier timeout left a queued job; finish ignored the route project/null exit; branch behind master reverted #459; placeholder evidence; missing route/contract/deadline/host coverage. | Fixed in `c0b705b3`: camelCase DTO plus `MergeSmokeJobContractTest`; docker-only before claim; one total deadline; claim joins pending verifications and `expire()` retires queued jobs; finish filters by `project_id` and normalizes null; merged `ae6269db`; evidence updated; route/controller/contract/deadline/host tests added. | fixed at `c0b705b3`; re-reviewed in round 2 |
| 2 | reviewer | The smoke clone required the base branch tip to equal the merge commit, so a second merge/human push produced a false `VERIFY_SMOKE_FAILED`; a null `base_branch` had no guard. | Fixed in `4473de4f`: `cloneAtCommit` verifies the merge commit is an ancestor of `origin/<base>` and checks it out detached; `smokeGate` skips a row with no base branch. Added moved-base and unreachable-commit tests plus the null-base skip test. | approved; final head `bdf140aa` (Jenkins #7); merged `93cfe2f8` |
