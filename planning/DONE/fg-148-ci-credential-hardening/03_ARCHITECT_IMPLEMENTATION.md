# 03 — Implementation (fg-148)

## Plan

1. Update example env/docs and Jenkins permission/rotation checklist to safe
   defaults and least privilege — verify: config/docs tests.
2. Add credential hygiene script and tests, wire to local checks — verify:
   shell tests and repository scan.
3. Add `scripts/jenkins/write-pilot-fixtures.sh` with PAT opt-in guard, 0600
   fixture/state output and redacted logs — verify: script tests with sentinel
   values.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `.env.example`, `backend/.env.example`, `agent/.env.example`, `docker-compose.override.yml`, `README.md`, `AGENTS.md` | MODIFY | App-mode defaults, PAT local-only warning, Jenkins service-account permission/rotation guidance. |
| `planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md` | MODIFY | Add least-privilege account and rotation/cleanup checklist. |
| `planning/DONE/fg-35-github-app-credentials/05_RUNBOOK.md` | MODIFY | Reconcile Compose override default note with fg-148 safe defaults. |
| `scripts/check-credential-hygiene.sh` | CREATE | Redacted tracked-file secret/env/default-config hygiene check. |
| `scripts/check-credential-hygiene.test.sh` | CREATE | FR1-FR4/NFR1-NFR2 sentinel, fixture allowlist, PAT-guard, file-mode and redaction tests for both scripts. |
| `scripts/verify-local.sh` | MODIFY | Wire hygiene check where appropriate (if cheap/read-only). |
| `scripts/jenkins/write-pilot-fixtures.sh` | CREATE | FR4 disposable pilot fixture/state writer refusing PAT without explicit opt-in, writing mode `0600` output and redacting token fields. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Docs/config | `scripts/check-credential-hygiene.test.sh` | Example defaults app/ALLOW_PAT=false; Jenkins permissions/rotation docs present | `bash scripts/check-credential-hygiene.test.sh` |
| FR2 | Shell | `scripts/check-credential-hygiene.test.sh` | Clean repo passes; token/env findings fail; fixture allowlist and redacted output | `bash scripts/check-credential-hygiene.test.sh` |
| FR3 | Docs/checklist | `scripts/check-credential-hygiene.test.sh`; `fg-140` runbook | Rotation/cleanup steps present; old-token validation documented | docs review + runbook checklist |
| FR4 | Shell | `scripts/check-credential-hygiene.test.sh` | `write-pilot-fixtures.sh` refuses PAT without explicit opt-in; 0600 fixture output and redacted token fields | `bash scripts/check-credential-hygiene.test.sh` |
| NFR1 | Backend/Agent | existing `ciRoutes.test.js`, `CiClientTest`, `harnessPrivacyService.test.js`, `harnessRedaction.test.js` | Jenkins token absent from agent/prompt/config/sandbox; PAT flags enforced | `cd backend && npm test -- ciRoutes.test.js` + `cd agent && mvn -q -Dtest=CiClientTest test` |
| NFR2 | Shell | `scripts/check-credential-hygiene.test.sh` | Sentinel secret never printed in stdout/stderr/files | `bash scripts/check-credential-hygiene.test.sh` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent planning review (PR #584) | 4 blocking: runbook path conflicts, dependency graph gaps, verification matrix gaps, concrete FR4 fixture target | Resolved in `649d28d9` and `49512d72`: concrete `write-pilot-fixtures.sh` target, fg-145 dependency and DONE runbook path reconciled | Re-reviewed and merged |
| 1 | Independent review (PR #590) | Not separately recorded in suite docs | Merged in PR #590 (`2af78688`) | Merged |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-17 | `2a2eb9fe` | `bash scripts/check-credential-hygiene.test.sh` 16/16 passed; `bash scripts/check-credential-hygiene.sh` clean (2400 tracked files); `bash scripts/verify-local-agent.test.sh` 30/30; backend `ciRoutes.test.js`/`githubAppAuthService.test.js`/`composeCiConfig.test.js` 47 passed; backend `harnessPrivacyService.test.js`/`harnessRedaction.test.js` 27 passed; agent `CiClientTest` passed; planning/template/claim checks pass | PR #590 in review; tests passed |
| 2026-12-30 | `2af78688` | Merge evidence: PR #590 merged as `2af78688`; existing verification evidence above retained; no new test run recorded | Merged (PR #590); suite moved to `DONE/` and index labels reconciled |
