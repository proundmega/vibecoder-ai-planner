---
id: "fg-114"
title: "Post-Merge Deploy-Preview Verification"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "medium"
created: "2026-12-06"
updated: "2026-12-06"
pr: 456
branch: "feat/fg-114-deploy-preview"
depends_on: ["fg-36"]
---

# 00 — Post-Merge Deploy-Preview Verification (fg-114)

> Light suite: backend-only deploy signal layered on fg-36d1 verification.

## Why this ticket exists

`fg-36` D13 is split because the two halves need different execution paths.
fg-36d1 already verifies the provider checks attached to the merge commit, but
it does not wait for a deploy preview. This slice adds an opt-in deploy gate:
when a project names a deployment environment, the verifier also waits for the
provider's deployment status for the merge commit before declaring the merge
verified.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A project can opt in with `post_merge_deploy_environment` (bounded text, blank disables). After the required merge checks pass and only when `post_merge_verify` is enabled, the verifier polls the provider deployment status for the merge commit in that environment until `post_merge_verify_timeout_seconds`. | Service tests cover a green check plus `success` deployment, `pending` then `success`, and no deployment appearing before the deadline. Route tests cover the setting and validation; the standard migration rollback check covers the new column. |
| FR2 | Terminal deploy outcomes are distinct from checks: `success` passes; `failure`/`error`/`inactive` fails immediately as `VERIFY_DEPLOY_FAILED`; `queued`/`in_progress`/`pending`/missing waits until the deadline then `VERIFY_DEPLOY_TIMEOUT`; a provider without deployment support fails closed as `VERIFY_DEPLOY_UNSUPPORTED`. | Service tests assert each outcome, the incident/audit payload, and the deadline/timeout path; the unsupported-provider test uses a capability-less provider. |
| FR3 | The provider contract exposes `supportsDeployments` and `getDeploymentStatus(projectRepo, commitSha, environment)`; GitHub Deployments is the first implementation, with bounded pagination and a normalized `{ state, url }` result. | GitHub provider tests cover newest-deployment selection, status normalization, empty results, pagination limits and provider errors. |
| NFR1 | Additive: no merge/rollback/ticket transition change, provider errors stay retryable, logs redact provider errors, and the existing verification sweep/incident behavior is unchanged when the setting is blank. | Existing merge-verification tests pass; a blank environment makes the same provider `getCommitChecks` calls as before. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | GitHub Deployments (and its statuses) is the deploy-preview source for the pilot. | The gate cannot observe the preview. | GitHub implementation + provider tests; GitLab/Forgejo stay deferred. |
| A2 | The merge commit SHA is the deployment ref. | The poll would watch the wrong ref. | The verifier uses the recorded merge commit SHA. |
| A3 | The deploy gate is an additional opt-in under `post_merge_verify`. | A project could set an environment but get no deploy polling. | `start()` returns `disabled` unless `post_merge_verify` is on, so no verification row exists to poll. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| DB | `projects.post_merge_deploy_environment` + rollback | new migration |
| Provider | deployment capability and GitHub Deployments read | `GitProvider`, GitHub provider |
| Verification | deploy poll after green checks; new incident codes | `PostMergeVerificationService` |
| API | `PUT /projects/:id` setting and validation | route/validator |
| Frontend | none in this slice; the setting is API-first | deferred UI |
| Rollback plan | revert the column, provider method and service branch | git revert |

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] Database/API/provider changes are additive and reviewed; no auth or existing-data migration.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #451, merged `74eb4545` | ☑ |
| Implementation completed | `da06723c`; review fix `57d3e25f`; merge head `09e711e1` | ☑ |
| Verification results | `03` → Results (backend full 2907; targeted 249; lint 0 errors); Jenkins PR-456 #1 (`cc1ffb33`), #2 (`a433797f`) and #3 (`4cd230f6`) SUCCESS; merged as `09e711e1` | ☑ |
| Suite closed | #456, merged `09e711e1`; `fg-36` D13 deploy preview closed; fg-114 D1/D2 remain deferred and fg-114 D3 is closed by fg-115 (#460) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | GitLab/Forgejo deployment support | fg-36 D13 | Provider | GitLab done in `fg-123`; Forgejo remains deferred (no deployments API) | done (GitLab, fg-123 #477, `c932bfd6`); Forgejo open |
| D2 | Deployment URL/environment selection and dashboard surfacing | fg-36 D13 | Observability | follow-up | open |
| D3 | Smoke command (fg-115) | fg-36 D13 | Agent | separate suite | done (fg-115 #460, `93cfe2f8`) |

## Decisions needed from the user

*None for the GitHub-first slice. The environment name is operator-supplied.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
