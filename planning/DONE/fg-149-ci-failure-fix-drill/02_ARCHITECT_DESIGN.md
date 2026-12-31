# 02 — Design (fg-149)

## Current state

The live pilot completed ticket #1 → PR #25 → Jenkins build #7 success →
reconcile → review approve → `human_approval`. The failure/fix branch is
covered by unit/integration tests but not a live Jenkins/agent run. `planner-test`
Jenkinsfile has a `CI_SMOKE_FAIL` boolean parameter, but the CI broker sends
only fixed parameters, so a deterministic failure needs a documented fixture:
a disposable failing job or a temporary job-config default toggle.

## Design

Add `scripts/jenkins/run-ci-drill.sh` and a runbook section:

1. Guard: refuse unless `--allow-disposable` and target repo/project/job match
   an explicit disposable allowlist; no production URLs/project IDs.
2. Prepare a disposable Jenkins job (or clone `planner-test` job XML) configured
   to fail deterministically (e.g. job default `CI_SMOKE_FAIL=true` or marker)
   and a disposable project/ticket/PR with required Jenkins check enabled.
3. Run worker/fix to publish SHA-1; broker triggers failure build; reconciler
   records failure; API checks/merge/autonomy evidence must fail closed.
4. Trigger reviewer/fix context; verify `ci.log_read` audit and bounded redacted
   excerpts in review/fix artifacts with no sentinel token.
5. Publish fix SHA-2; reconfigure job to pass (restore default false), trigger
   build; resolve success; gate evidence success.
6. Verify UI CI panel/ticket checks; scan DB/logs/messages for sentinels; clean
   up disposable PR/branch/job/project or record intentional retention.

The script handles setup/restore/cleanup and prints only IDs/hashes/counts.

## Failure modes and recovery

| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Job fails/passes unexpectedly | Build result differs from fixture expectation | Script checks `CI_SMOKE_FAIL` default/restore; abort before gate assertions | Restore job config and rerun |
| Gate does not block on failed build | Checks API/gate response shows success | Regression test + drill fails loudly; inspect resolver/config | Block rollout; fix gate and rerun |
| Fix build never starts/queued | Queue/build timeout | Bounded timeout; reconciler marks error; cleanup job | Check Jenkins executor/service account |
| Secret appears in prompt/log | Sentinel scan fails | Abort/redact, capture IDs only; rotation procedure | Rotate credential and fix redaction |
| Cleanup blocked (open lease/PR) | Cleanup script reports IDs | Manual cleanup checklist; leave disposable IDs recorded | Finish or explicitly retain with owner approval |

## Security considerations

- Never use production project/job/PR; guard by explicit disposable allowlist
  and project ID.
- No token values in script args/output/state/evidence; use private env file
  with mode check and redacted error handling.
- Bounded logs/excerpts only; do not add sandbox egress to Jenkins.
- Cleanup is scoped to IDs created by the drill; no broad Jenkins/Docker cleanup.

## Rollout

Run once in disposable pilot stack against `planner-test`; record failed/green
SHAs, gate/reviewer/fix evidence, UI check and cleanup in `03` Results. Roll back
by restoring backed-up Jenkins config, deleting only disposable PR/branch/job/
project created by the drill; no backend/schema rollback.
