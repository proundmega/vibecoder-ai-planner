# 01 — Requirements (fg-148)

## Problem

The pilot setup and example env file make local PAT mode and a shared Jenkins
account easy to reuse. Production needs explicit credential ownership,
least-privilege scopes, safe secure defaults, rotation/revocation steps and a
repeatable hygiene check so tokens are not committed or printed accidentally.

## Goals and non-goals

**Goals:** make GitHub App mode and per-project least-privilege Jenkins service
accounts the documented defaults; require explicit opt-in for local PAT mode;
add a tracked credential-hygiene check and rotation/cleanup checklist; ensure
tests and setup scripts never expose token values.

**Non-goals:** building a full secret-manager/vault integration, automated
provider key issuance, or credential expiry dashboards (`00` D1).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | GitHub App mode (`GITHUB_AUTH_MODE=app`) and per-project repo credential delivery already exist from `fg-35`. | Additional backend/agent credential work is required. | fg-35 docs/tests and config audit. | open |
| A2 | Jenkins supports job/folder-scoped service users or API tokens with build/read permissions. | Deployment requires a shared account with extra permissions and a documented risk acceptance. | Runbook permission checklist and staging validation. | open |
| A3 | Tracked tests contain synthetic token-shaped fixtures that the hygiene check must distinguish from real secrets. | Script needs an allowlist or test-path rule. | Hygiene script tests with fixture/sentinel cases. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Update `.env.example`, agent env docs, README/CI runbook and workspace setup guidance to default to `GITHUB_AUTH_MODE=app`/`ALLOW_PAT=false`, describe a dedicated per-project Jenkins service account with least-privilege permissions, and mark PAT/shared-token mode as explicit local-only opt-in. | Docs/config tests assert defaults and required permission lists; no real secret values present. |
| FR2 | Add `scripts/check-credential-hygiene.sh` (wired to local verification or docs) that scans tracked files for env files/private keys/credential-shaped values while allowing synthetic test fixtures, and validates example config defaults; it exits non-zero on real-looking findings with redacted output. | Shell tests cover clean repo, committed `.env`, real-looking token finding, test-fixture allowlist and non-disclosure of matched value. |
| FR3 | Provide a rotation/cleanup checklist covering Jenkins service token, provider key, GitHub App installation/PAT, disposable test PRs/branches/projects and refresh state files, with steps that never log secrets and verify old credentials fail. | Runbook checklist and script/test assertions cover rotation/revocation commands and post-rotation validation; owner can execute without editing tracked files. |
| FR4 | Add tracked `scripts/jenkins/write-pilot-fixtures.sh` to write disposable pilot fixture/state JSON for local smoke runs; it rejects PAT mode unless `--allow-local-pat` or `ALLOW_LOCAL_PAT=1` is set, writes fixture/state files with mode `0600`, and redacts token fields from stdout/stderr. | Shell tests cover refusal without opt-in, success with explicit flag, file mode `0600` and redacted output for fixture JSON and logs. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Authentication remains server/credential derived; Jenkins tokens never enter agent env, provider config, prompts or sandbox, and GitHub PAT fallback is only allowed with explicit backend+agent flags. | Existing `fg-140`/`fg-35` tests plus docs/assertions pass; sentinel scan confirms absence. |
| NFR2 | Hygiene/rotation tooling never prints raw secrets; errors/matches are redacted and bounded. | Sentinel tests capture stdout/stderr/files and assert no secret value. |

## In scope

- Example env/docs/runbook updates and least-privilege credential guidance.
- Tracked credential-hygiene script + tests.
- Rotation/cleanup checklist and tracked pilot fixture writer with PAT guard.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | None expected; uses existing auth/config. | Existing tests |
| Database/migrations | None. | — |
| Frontend | None. | — |
| Agent/harness | Explicit opt-in guard for PAT fallback; Jenkins broker remains secretless. | Agent/backend auth tests |
| Permissions/auth | Tightens default credential mode and documents least privilege; explicit flags preserve local dev. | Config docs tests, security review |
| Background jobs/external calls | Hygiene script is read-only/audit; no runtime service new. | Shell tests |
| Downstream tickets | Unblocks safe production rollout of `fg-140`/`fg-147`; complements `fg-35`. | Cross-reference |
| Rollback | Revert env/example/docs and guard script; existing App/PAT behavior remains controlled by env flags. | `02` Rollout |

## Out of scope

- Credential expiry dashboards/inventory (`00` D1), external vault integration,
  and provider account lifecycle automation.

## Dependencies

- Depends on: `fg-35`, `fg-140`, `fg-145`.
- Blocks: production onboarding sign-off in `fg-147`.
