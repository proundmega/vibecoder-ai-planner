# 03 — Implementation (fg-146)

## Plan

1. Add tracked refresh script, config parser and safe trigger flow — verify:
   shell tests with mock Jenkins/GitHub endpoints.
2. Add lock/state/retry/log-redaction behavior — verify: concurrency, retry and
   sentinel tests.
3. Add runbook/cron/systemd instructions and migrate `planner-test` sample —
   verify: docs checks and a live dry-run/one-cycle confirmation.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `scripts/jenkins/refresh-projects.sh` | CREATE | Config-driven multi-repo local refresh with lock/state/retry/redaction. |
| `scripts/jenkins/projects.example.conf` | CREATE | Documented example rows for planner-test and another repo. |
| `scripts/jenkins/refresh-projects.test.sh` | CREATE | FR1-FR4/NFR1-NFR3 mock tests (duplicate skip, 409, lock, retry, redaction, params). |
| `scripts/jenkins/README.md` | CREATE | Local refresh runbook: config format, cron/systemd install, permissions, troubleshooting, redaction and removal. |
| `planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md` | MODIFY | Link to the local refresh runbook and outbound polling guidance. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Shell | `scripts/jenkins/refresh-projects.test.sh` | Multi-repo config loads and processes both repos without secrets in args/output | `bash scripts/jenkins/refresh-projects.test.sh` |
| FR2 | Shell | `scripts/jenkins/refresh-projects.test.sh` | New SHA triggers once; existing build/state/409 skip | `bash scripts/jenkins/refresh-projects.test.sh` |
| FR3 | Shell | `scripts/jenkins/refresh-projects.test.sh` | Lock, retry/backoff, bounded state and redacted logs | `bash scripts/jenkins/refresh-projects.test.sh` |
| FR4 | Shell | `scripts/jenkins/refresh-projects.test.sh` | Encoded params, crumb/cookie, malicious ref rejection | `bash scripts/jenkins/refresh-projects.test.sh` |
| NFR1 | Shell | `scripts/jenkins/refresh-projects.test.sh` | Sentinel token absent from logs/state/argv; mode check | `bash scripts/jenkins/refresh-projects.test.sh` |
| NFR2 | Docs/review | `scripts/jenkins/README.md` | No listener; polling/cron documented as local refresh path | docs/check review |
| NFR3 | Shell | `scripts/jenkins/refresh-projects.test.sh` | Concurrent run skip and state trimming | `bash scripts/jenkins/refresh-projects.test.sh` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent planning review (PR #584) | 4 blocking: runbook path conflicts, dependency graph gaps, verification matrix gaps, fg-148 FR4 concrete target | Resolved in `649d28d9` and `49512d72`: runbook references moved to DONE, fg-145 dependencies added, matrix paths updated and concrete fixture writer target fixed | Re-reviewed and merged |
| 1 | Independent review (PR #589) | 1 blocking: crumb/session cookie state was not explicitly scoped to each project jar; multi-repo test did not assert every trigger's crumb/session cookie | Fixed in `bddd19c7`: crumb state reset per project and keyed by jar, FR1 test now asserts every trigger has crumb and session cookie with two distinct per-project jars | Merged in PR #589 (`52254eeb`) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-17 | `cedeb3d0` | Hermetic shell suite 16/16 passed: multi-repo config, seen-build/state/409 skip, lock, retry/backoff, bounded state/log rotation/redaction, encoded params/crumb/cookie/malicious ref rejection, dry-run/check and runbook docs; planning/claim checks clean | PR #589 in review; tests passed |
| 2026-12-17 | `bddd19c7` | Per-project crumb reset/jar keying fixed; FR1 multi-repo test asserts crumb and session cookie on every trigger and two distinct cookie jars; hermetic shell suite 16/16 passed | PR #589 updated; re-review pending |
| 2026-12-30 | `52254eeb` | Merge evidence: PR #589 merged as `52254eeb`; existing verification evidence above retained; no new test run recorded | Merged (PR #589); suite moved to `DONE/` and index labels reconciled |
