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
| `.env.example`, `agent/.env.example`, `README.md`, `AGENTS.md` | MODIFY | App-mode defaults, PAT local-only warning, Jenkins service-account permission/rotation guidance. |
| `planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md` | MODIFY | Add least-privilege account and rotation/cleanup checklist. |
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
| NFR1 | Backend/Agent | existing `ciRoutes.test.js`, `CiClientTest`, `harnessPrivacyDeletion.test.js` | Jenkins token absent from agent/prompt/config/sandbox; PAT flags enforced | `cd backend && npm test -- ciRoutes.test.js` + `cd agent && mvn -q -Dtest=CiClientTest test` |
| NFR2 | Shell | `scripts/check-credential-hygiene.test.sh` | Sentinel secret never printed in stdout/stderr/files | `bash scripts/check-credential-hygiene.test.sh` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | pending | pending planning review | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | Planned; not run |
