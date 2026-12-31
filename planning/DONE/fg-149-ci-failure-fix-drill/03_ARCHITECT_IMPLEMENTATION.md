# 03 — Implementation (fg-149)

## Plan

1. Add disposable failure-drill script/runbook with guards, job setup/restore
   and cleanup — verify: shell tests and dry-run.
2. Exercise failing SHA through worker/Jenkins/reconcile and assert gate blocks
   — verify: live API/DB evidence + existing gate tests.
3. Exercise reviewer/fix context and green fix SHA; record UI/cleanup/sentinel
   evidence — verify: live evidence + sentinel scan + existing review/CI tests.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `scripts/jenkins/run-ci-drill.sh` | CREATE | Disposable failure/fix drill orchestration, guards, restore/cleanup and redacted output. |
| `scripts/jenkins/run-ci-drill.test.sh` | CREATE | Guard, dry-run, config restore/cleanup and redaction tests. |
| `scripts/jenkins/README.md` | MODIFY | Failure/fix drill runbook section and cleanup checklist. |
| `planning/fg-149-ci-failure-fix-drill/03_ARCHITECT_IMPLEMENTATION.md` | MODIFY at implementation | Record live drill IDs/SHAs, gate/reviewer/fix/UI/cleanup evidence without secrets. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Shell + live | `scripts/jenkins/run-ci-drill.test.sh` | Deterministic fail fixture setup/restore; live failed build for exact SHA recorded | `bash scripts/jenkins/run-ci-drill.test.sh` + live drill |
| FR2 | Backend + live | existing `mergeService.test.js`, `autonomyGate.test.js`; live checks/merge evidence | Failed/missing/pending exact-SHA Jenkins check blocks gate and autonomy; no queue | `cd backend && npm test -- mergeService.test.js autonomyGate.test.js` + live evidence |
| FR3 | Live + regression | live DB/audit evidence; existing `ciClient`/`ciRoutes` tests | `ci.log_read` bounded redacted context for reviewer/fix; new fix SHA success unblocks gate | live drill + `cd backend && npm test -- ciRoutes.test.js` |
| FR4 | Live checklist + sentinel | `scripts/jenkins/README.md` UI checklist and sentinel scan in runbook | UI CI/ticket state checked; cleanup recorded; no sentinel secret in DB/logs/messages | live checklist + sentinel scan command |
| NFR1 | Backend/Agent + live | `backend/src/__tests__/ciRoutes.test.js`, `CiClientTest.java`, live sentinel scan | No token/key/secret in prompts, logs, messages, audit or evidence | `cd backend && npm test -- ciRoutes.test.js` + live scan |
| NFR2 | Live checklist | runbook cleanup checklist | Disposable IDs deleted or retention recorded; no lease/runtime leftovers | live cleanup verification |
| NFR3 | Shell + live | `scripts/jenkins/run-ci-drill.test.sh` | Production target refused; timeouts/queue bounds respected; scoped cleanup | `bash scripts/jenkins/run-ci-drill.test.sh` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent planning review (PR #584) | Dependency graph gaps for follow-up drill | Resolved in `649d28d9`: added fg-141/fg-142/fg-143 dependencies and requirement references | Re-reviewed and merged |
| 1 | Independent review (PR #592) | Not separately recorded in suite docs | Merged in PR #592 (`e0eca652`); evidence docs PR #593 (`d628ab8d`) | Merged |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-17 | `5fc2dd32` | `bash scripts/jenkins/run-ci-drill.test.sh` 35/35 passed (guards/dry-run, clone/update/restore/cleanup, secret rejection/redaction, exact-SHA failure merge block/log bounds/tokens, green fix exact-SHA/log bounds, docs checklist); `bash scripts/check-credential-hygiene.sh` clean (2405 tracked files); backend `mergeService.test.js`/`autonomyGate.test.js`/`ciRoutes.test.js` 77 passed | PR #592 in review; tests passed |
| 2026-12-17 | `5fc2dd32` | Live local Jenkins disposable rehearsal: job `fg149-drill-smoke-1797566923` cloned from `planner-test`, prepared `CI_SMOKE_FAIL=true`, restored pass config, cleanup deleted job (Jenkins GET 404), state/backup removed; job `fg149-live-build-1797566966` exact SHA `94afd7bcc6de8d1d6af43e5268dd694a6b8818e0` build #1 FAILURE with `CI_SMOKE_FAIL=true` and restore/green build #2 SUCCESS; cleanup deleted job | FR1 live config/failure/green passed; full broker failed-SHA gate/reviewer-fix prompt/visual UI drill pending disposable ticket/PR fixture |
| 2026-12-17 | `5fc2dd32` | Live pilot project 9 / ticket 1 `verify-fix` at SHA `94afd7bcc6de8d1d6af43e5268dd694a6b8818e0`: gate=success, check `planner-test`=success, build #7 success (`d9d2c58f-a517-4259-a023-9d39acbaef18`), bounded log 3831 chars <= 4096, `ci.log_read` audit metadata `{limit:4096, offset:0, returned:3831, truncated:false}`, no token output | FR3/NFR1 live green/audit/log-bound evidence passed; failed-SHA live broker gate and visual UI checklist remain pending |
| 2026-12-18 | `e0eca652` | Live full drill on disposable project `12` / ticket `3` / Jenkins job `fg149-drill-1797610502307` / PR `proundmega/planner-test#26`: worker published SHA `8f210e4c64bab88d6e61bf39b3e8b98b68eaab7b`, broker triggered exact-SHA build #1 `FAILURE`, `verify-failure` reported `gate=failure` / `reason=check_failed`, check count `1`, merge blocked `409`, bounded log excerpt `4052` chars; reviewer (`agent 2`) and fix worker (`agent 1`) recorded `ci.log_read` audit rows with `limit=2048, offset=0, returned=2048, truncated=true`; manual fix request published SHA `3f51a1775a04678c743410d179051714db4f2c02`, broker triggered build #2 `SUCCESS`, `verify-fix` reported `gate=success` / `reason=green`, check count `1`, bounded log excerpt `3909` chars; `bash scripts/jenkins/run-ci-drill.test.sh` 35/35, hygiene clean (2405 tracked files), planning/template/claim checks passed | FR1/FR2/FR3/NFR1/NFR3 live failure/fix gates and bounded context passed |
| 2026-12-18 | `e0eca652` | Live UI, sentinel and cleanup evidence on the disposable fixture: temporary headless Cypress run 3/3 against pilot frontend `:13000` verified Project Settings → CI panel (`Configured`, `Enabled`, `Required check`, `API token configured (hidden)`, `Webhook off`, job/check values, empty token input, no token in DOM), ticket detail without secrets, and app API `/api/v1/git/3/review/checks` exact-SHA `gate.state=success` / check `success`; screenshots retained at `~/.vibecode-pilot/fg149-evidence/` (mode `600`); sentinel scan checked 6 secrets with 0 hits across fixture DB tables (tickets, messages, phases, review attempts/findings, fix requests, review diffs, CI builds/audit/deliveries, harness runs/events/checkpoints/leases/usage, CI config, repo, provider credentials/models, grants, notifications), evidence files and supervisor/API/manager logs, with no webhook secret configured; cleanup closed PR #26, deleted its branch, deleted the Jenkins job (GET 404), removed project/ticket/CI config/provider credential/model/grants, restored runtimes to project 9 stopped, stopped supervisor, removed temp files/workspace, and retained 36 append-only `harness_events` rows per append-only policy | FR4/NFR1/NFR2 passed; observed follow-ups `/api/v1/git/:projectId/reviews` 500 for projects 9/12 and missing rendered ticket CI builds/checks panel (checks verified through app API) tracked for a separate fix PR |
| 2026-12-30 | `e0eca652` | Merge evidence: PR #592 merged as `e0eca652`; existing verification evidence above retained; no new test run recorded | Merged (PR #592); suite moved to `DONE/` and index labels reconciled |
