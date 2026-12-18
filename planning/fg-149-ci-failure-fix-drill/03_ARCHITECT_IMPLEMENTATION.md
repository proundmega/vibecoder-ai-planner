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
| 0 | pending | pending planning review | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | Planned; not run |
