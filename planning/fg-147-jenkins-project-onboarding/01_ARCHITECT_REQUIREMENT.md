# 01 — Requirements (fg-147)

## Problem

There is no reusable Jenkinsfile template or safe job-onboarding command. The
`planner-test` run exposed friction: a freestyle job had to be replaced with a
Pipeline job, the branch spec did not match the repo default branch, the
Jenkinsfile target checkout needed exact `GIT_SHA`, and the project needed a
repo-profile/CI-config checklist plus branch metadata cleanup.

## Goals and non-goals

**Goals:** provide a reusable Jenkinsfile template and idempotent onboarding
script/runbook that creates or updates a parameterized Pipeline-from-SCM job,
backs up existing config, validates fixed CI parameters, and documents the
project/repo/Jenkins configuration checklist.

**Non-goals:** automatically creating GitHub branch protection rules (`00` D1),
issuing credentials (`fg-148`), installing refresh cron (`fg-146`) or changing
backend CI broker contracts.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Jenkins accepts Pipeline job XML via `createItem`/`config.xml` with an existing SCM credentials id and supports `buildWithParameters`. | Script must fall back to documented manual setup. | Mock/validate XML and live rollout check. | open |
| A2 | Repositories contain a testable static/runtime check (e.g. `node --check script.js` or configured verify command) and have a stable default branch. | Onboarding cannot produce a deterministic green build. | Sample Jenkinsfile run and `planner-test` validation. | open |
| A3 | Jenkins job config backup can be stored locally/artifact with secrets excluded. | Need an alternate export path. | Backup redaction test/checklist. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Provide a tracked sample `Jenkinsfile` template with the five fixed parameters (`TICKET_ID`, `GIT_SHA`, `GIT_REF`, `BASE_BRANCH`, `PR_URL`), exact-SHA checkout when provided, bounded timeout, verification command hook and a documented optional failure toggle. | Template lint/parse and script test verify parameter names, SHA checkout and failure-hook behavior. |
| FR2 | Provide an idempotent onboarding script that configures/updates a Pipeline-from-SCM Jenkins job for a repo (branch spec, Jenkinsfile path, credentials id), backs up existing config and runs a validation build/test connection; fails closed on missing job/repo/param validation. | Script tests with mock Jenkins endpoints cover create, update, backup, idempotent re-run, missing credentials/config and dry-run. |
| FR3 | Provide an onboarding runbook/checklist covering default branch, Jenkinsfile, Jenkins service account/job, project repo connection/`base_branch`, CI config/test connection, `checkName`/required check, repo profile verification commands, local refresh cron, plus `planner-test` example. | Docs checklist exists with links and no secret values; validation matrix includes live onboarding smoke. |
| FR4 | Onboarding validation confirms the job exposes the five parameters and a test build reports a normalized success for an exact SHA; when using a local Jenkins with no public IP, the script uses outbound API only and does not require a webhook URL. | Script/rehearsal evidence and test assertions for parameter list/normalized result. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | No Jenkins token or credentials in tracked files, backups, XML, logs or argv; secrets come from private env file/env and urls with userinfo are rejected. | Sentinel/redaction tests and backup content check pass. |
| NFR2 | Existing Jenkins job config is backed up before mutation; no delete/recreate without explicit force flag; failed updates leave the prior config restorable. | Script tests verify backup-before-write, failure atomicity/rollback and no implicit delete. |
| NFR3 | Onboarding is idempotent and bounded: repeated runs converge, request timeouts/bounds apply, and output contains redacted diagnostics. | Mock tests assert repeat run no-op/diff, timeout/error handling and redaction. |

## In scope

- Sample Jenkinsfile template and onboarding script/runbook.
- Mock/shell tests and one disposable local Jenkins validation.
- Documentation of repo/profile/CI settings.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | None. | — |
| Database/migrations | None. | — |
| Frontend | None. | — |
| Agent/harness | No agent contract change; uses fixed parameters already supported by `fg-140`. | Existing CI tests |
| Permissions/auth | Jenkins token needs Job/Create/Configure/Build on target job/folder; documented least privilege. | Runbook + mock 403 tests |
| Background jobs/external calls | Onboarding script calls Jenkins API externally; no new runtime service. | Script tests |
| Downstream tickets | Enables repeatable project onboarding; complements `fg-146` refresh and `fg-148` credentials. | Cross-reference |
| Rollback | Restore backed-up Jenkins XML before `config.xml`; delete only jobs created by onboarding if explicit; no DB changes. | `02` Rollout |

## Out of scope

- GitHub branch protection automation (`00` D1), dedicated credential issuance
  (`fg-148`), general CI provider onboarding (`fg-140` D3).

## Dependencies

- Depends on: `fg-140`, `fg-145`, `fg-141`, `fg-146`, `fg-148`.
- Blocks: smooth multi-project rollout.
