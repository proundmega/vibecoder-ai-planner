# 03 — Implementation (fg-147)

## Plan

1. Add Jenkinsfile template and onboarding script with XML backup/update/verify
   — verify: shell tests against mock Jenkins API.
2. Add onboarding runbook/checklist and `planner-test` example — verify: docs
   checks + checklist review.
3. Run dry-run/create/update/idempotent smoke on local Jenkins — verify:
   live job parameter + validation build evidence.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `scripts/jenkins/Jenkinsfile.example` | CREATE | Parameterized pipeline template for project onboarding. |
| `scripts/jenkins/onboard-project.sh` | CREATE | Idempotent Pipeline job onboarding with backup, validation and dry-run. |
| `scripts/jenkins/onboard-project.test.sh` | CREATE | FR1-FR4/NFR1-NFR3 mock tests. |
| `scripts/jenkins/README.md` | MODIFY | Extend the fg-146 refresh runbook with onboarding checklist, credential handling and rollback. |
| `planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md` | MODIFY | Link onboarding flow and fixed parameter contract. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Shell/template | `scripts/jenkins/onboard-project.test.sh` | Jenkinsfile parameters, exact-SHA checkout and failure toggle present | `bash scripts/jenkins/onboard-project.test.sh` |
| FR2 | Shell | `scripts/jenkins/onboard-project.test.sh` | Mock create/update/backup/idempotent rerun and failure paths | `bash scripts/jenkins/onboard-project.test.sh` |
| FR3 | Docs/review | `scripts/jenkins/README.md` | Onboarding checklist covers branches, repo/profile, CI config, cron and cleanup | docs review + `node planning/check-planning.js` |
| FR4 | Shell/live | `scripts/jenkins/onboard-project.test.sh`; live parameter/build smoke | Five params exposed and exact-SHA test build validates with outbound API only | `bash scripts/jenkins/onboard-project.test.sh` + recorded live smoke |
| NFR1 | Shell | `scripts/jenkins/onboard-project.test.sh` | Sentinel token absent from XML/backup/logs; userinfo URL rejected | `bash scripts/jenkins/onboard-project.test.sh` |
| NFR2 | Shell | `scripts/jenkins/onboard-project.test.sh` | Backup-before-mutation; no delete without explicit force; failure restore path | `bash scripts/jenkins/onboard-project.test.sh` |
| NFR3 | Shell | `scripts/jenkins/onboard-project.test.sh` | Repeat run converges; timeout/redaction tests | `bash scripts/jenkins/onboard-project.test.sh` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent planning review (PR #584) | 4 blocking: runbook path conflicts, dependency graph gaps, verification matrix gaps, concrete FR4 fixture target | Resolved in `649d28d9` and `49512d72`: README moved to MODIFY over fg-146 runbook, fg-148 dependency added, DONE runbook path updated | Re-reviewed and merged |
| 1 | Independent review (PR #591) | Not separately recorded in suite docs | Merged in PR #591 (`3e6fc595`) | Merged |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-17 | `cf985e5a` | `bash scripts/jenkins/onboard-project.test.sh` 22/22 passed (template params/exact-SHA/timeout/failure toggle; dry-run create/update; create/update/backup/idempotent rerun; non-Pipeline refusal/force-recreate; rollback; missing args/env/params; validation failure+timeout; token/log/backup redaction; docs checklist); `bash scripts/check-credential-hygiene.sh` clean (2403 tracked files); local Jenkins outbound `--dry-run` planned creation for a nonexistent disposable job with no mutation; planning/template/claim checks pass | PR #591 in review; hermetic tests and outbound dry-run passed; full live create/update/validation smoke remains for disposable Jenkins rehearsal |
| 2026-12-30 | `3e6fc595` | Merge evidence: PR #591 merged as `3e6fc595`; existing verification evidence above retained; no new test run recorded | Merged (PR #591); suite moved to `DONE/` and index labels reconciled |
