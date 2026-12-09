---
id: "fg-123"
title: "GitLab Deploy-Preview Verification"
status: in_review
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
| FR1 | The GitLab provider reports the newest deployment for a commit/environment from the GitLab Deployments API, with `success`, `failure` (failed/canceled/error) and `pending` states, a sanitized URL, and the environment name. | Provider tests cover success, failure/canceled, environment filtering and URL sanitization. |
| FR2 | A missing deployment returns `missing`; an invalid SHA/environment is rejected before any call; a read error is classified retryable; pagination is bounded and fails closed at the cap. | Provider tests cover missing, invalid input and a retryable 503. |
| FR3 | GitLab advertises `supportsDeployments` and the verifier polls it after green checks; a provider without the API still fails the deploy gate closed. | Capability assertion, a GitLab `start()` test that calls `getDeploymentStatus`, and a direct unsupported-provider gate test. |
| NFR1 | No schema, migration, route or API-contract change; GitHub and other providers are unchanged; the Forgejo deployment follow-up remains deferred. | Existing provider/verification suites pass; no generated API diff. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | GitLab supports `sha` and `environment` filters on `/deployments` in the supported versions. | The provider would need client-side filtering over a larger page. | The request carries both filters and also re-checks the environment name locally. |
| A2 | The newest deployment is the one with the latest `updated_at`/`created_at`. | An older rerun could win. | `newestDeployment` compares both timestamps; the provider test puts a newer match second. |
| A3 | A canceled deployment did not complete, so it fails the gate. | A canceled run would be treated as pending until the deadline. | `normalizeDeploymentState` maps canceled to failure; covered by the provider test. |

## Change impact

`GitProvider` marks GitLab deployments-capable; the GitLab provider adds
`getDeploymentStatus` using the existing authenticated request/timeout helper
and `safeReviewUrl`. The verifier already calls the provider method behind the
capability check, so no service/route/schema change is needed. Tests update the
capability expectation, add provider coverage and switch the unsupported-provider
case to Forgejo.

Failure modes and security:

- The deployment URL is sanitized through `safeReviewUrl`; non-HTTP values are
  dropped.
- Read errors stay retryable and the row remains pending until the deadline;
  unsupported providers still fail closed.
- The request is bounded by the provider timeout, page cap and the deployment
  environment length already normalized by the verifier.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database schema, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Forgejo/Gitea deployment verification | fg-114 D1 | Provider | follow-up; those providers expose no deployments API | open |
| D2 | Deployment URL/environment dashboard surfacing | fg-114 D2 | Observability | separate follow-up | open |

## Decisions needed from the user

*None; GitLab joins GitHub behind the existing opt-in deploy environment, and
Forgejo stays an explicit fail-closed provider.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
