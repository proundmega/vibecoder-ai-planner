---
id: "fg-123"
title: "GitLab Deploy-Preview Verification"
status: done
priority: "P3"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-08"
updated: "2026-12-08"
pr: 477
branch: "feat/fg-123-gitlab-deploy-preview"
depends_on: ["fg-114"]
---

# 00 — GitLab Deploy-Preview Verification (fg-123)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

fg-114 polls a deployment environment after the post-merge checks pass, but
only GitHub implements the deployments API. A GitLab project with a
`post_merge_deploy_environment` therefore fails closed with
`VERIFY_DEPLOY_UNSUPPORTED`. This ticket adds the GitLab Deployments read so
the same gate works for GitLab; Forgejo remains deferred.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The GitLab provider reports the newest deployment for the recorded merge commit and environment, matching `deployment.sha` client-side (GitLab has no SHA filter) alongside the environment filter. It maps `success`, `failure` (failed/canceled/error) and `pending`, and surfaces only the sanitized `environment.external_url`. | Provider tests cover SHA/environment filtering, a newer other-commit deployment, success, failure/canceled, pending states, updated_at precedence, unsafe URLs and the ignored deploy-job URL. |
| FR2 | A missing deployment returns `missing`; an invalid SHA/environment is rejected before any call; a read error is classified retryable; pagination is bounded and fails closed at the 50-page cap. | Provider tests cover missing, invalid input, a retryable 503, multi-page reads and the page cap. |
| FR3 | GitLab advertises `supportsDeployments` and the verifier polls it after green checks; a provider without the API still fails the deploy gate closed. | Capability assertion, a GitLab `start()` test that calls `getDeploymentStatus`, and a direct unsupported-provider gate test. |
| NFR1 | No schema, migration, route or API-contract change; GitHub and other providers are unchanged; the Forgejo deployment follow-up remains deferred. | Existing provider/verification suites pass; no generated API diff. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | GitLab has no `sha` filter on `/deployments`; the API supports `environment`, and the provider matches `deployment.sha` client-side. | A newer deployment of another commit could satisfy or fail the gate. | The request carries `environment`; the response is filtered by `deployment.sha` case-insensitively. Tests cover a newer other-SHA deployment and only-other-SHA rows. |
| A2 | The newest deployment is the one with the latest `updated_at`/`created_at`. | An older rerun could win. | `newestDeployment` prefers `updated_at`; the provider test puts a later `created_at` on a loser with an older `updated_at`. |
| A3 | A canceled deployment did not complete, so it fails the gate. | A canceled run would be treated as pending until the deadline. | `normalizeDeploymentState` maps canceled to failure; covered by the provider test. |

## Change impact

`GitProvider` marks GitLab deployments-capable; the GitLab provider adds
`getDeploymentStatus` using the existing authenticated request/timeout helper,
client-side SHA + environment matching and `safeReviewUrl`. The verifier already
calls the provider method behind the capability check, so no service/route/schema
change is needed. Tests update the capability expectation, add provider coverage
and switch the unsupported-provider case to Forgejo.

Failure modes and security:

- GitLab ignores a `sha` query, so the provider filters `deployment.sha`
  client-side; a newer deployment of another commit cannot win.
- Only `environment.external_url` is surfaced; non-HTTP values are dropped and
  the CI job URL is not treated as an environment URL.
- Read errors stay retryable and the row remains pending until the deadline;
  unsupported providers still fail closed.
- The request is bounded by the provider timeout and the 50-page cap; the
  environment length is already normalized by the verifier.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database schema, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan + implementation | PR #477; feature `dd239efa`, review fix `51ef9d6c`; master merge `dd5606c1`; merge head `c932bfd6` | ☑ |
| Verification results | `03` → Results (backend full 2978; targeted 143; lint 0 errors); Jenkins PR-477 #3 (`d15483b2`) SUCCESS; merged as `c932bfd6` | ☑ |
| Suite closed | #477 merged `c932bfd6`; GitLab half of `fg-114` D1 closed; Forgejo and the dashboard remain deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Forgejo/Gitea deployment verification | fg-114 D1 | Provider | follow-up; those providers expose no deployments API | open |
| D2 | Deployment URL/environment dashboard surfacing | fg-114 D2 | Observability | separate follow-up | open |

## Decisions needed from the user

*None; GitLab joins GitHub behind the existing opt-in deploy environment, and
Forgejo stays an explicit fail-closed provider.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
