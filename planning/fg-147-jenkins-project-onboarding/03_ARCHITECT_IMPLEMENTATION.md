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
| 0 | pending | pending planning review | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | Planned; not run |
