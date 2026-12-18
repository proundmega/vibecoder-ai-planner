# 01 — Requirements (fg-150)

## Problem

Forgejo/Gitea review reads now work, but `supportsMerge` is false and the
provider has no `mergeReview`, so `MergeQueueService` returns `MERGE_BLOCKED`
before checks run and `verify-failure` cannot observe the checks block. The
ticket surface also lacks a human Merge action; `PhaseHumanApproval` only
offers a phase-transition shortcut and `MergeQueuePanel` only lists/forces rows.

## Goals and non-goals

**Goals:** implement Gitea/Forgejo PR merging through the provider contract,
enable the existing deterministic merge gates for those providers, and add a
ticket Merge button that calls `POST /api/v1/git/:ticketId/review/merge` with
the approved head SHA.

**Non-goals:** letting the model/reviewer call provider APIs directly, changing
merge queue ordering/gates, configuring Gitea auto-merge policy or onboarding a
merger runtime for it (`00` D3; an already-allowlisted `auto_merge_low_risk`
policy can use the new provider capability through the existing deterministic
gates), HTTP agent push (`00` D1), provider-neutral review comments (`00` D2),
or auto-deleting branches (`00` D4).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Gitea 1.22 `POST /repos/:owner/:repo/pulls/:index/merge` accepts `Do` (`merge`, `squash`, `rebase`) and `head_commit_id`. | Methods or pinning need adaptation; tests cover the contract. | Local Gitea Swagger schema, provider tests and live disposable merge with pinned head. | validated |
| A2 | After a successful merge, fetching the PR returns `merged=true` and `merge_commit_sha`. | Merge SHA may be absent; audit falls back to reviewed head. | Local Gitea API shape, provider unit test and live post-merge read. | validated |
| A3 | Existing backend merge route already enforces phase/head/checks/queue/audit and UI only needs to submit the request. | Would need extra route validation changes. | `MergeQueueService.request`/`MergeService` tests. | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Add Forgejo/Gitea `mergeReview(projectRepo, reviewNumber, { method, expectedHeadSha, commitTitle, commitMessage })` calling the Gitea merge API with `Do` mapping (`merge`/`squash`/`rebase`), optional `head_commit_id` pin and merge message fields; return `{ merged: true, sha, method }` and classify 404/405/409/423, head mismatch and retryable errors. Enable `supportsMerge` and `mergeMethods` for `forgejo`/`gitea`. | Provider tests mock fetch and assert URL/body/method mapping, post-merge SHA read, already-merged/head-moved/blocked/retryable errors and capability metadata. |
| FR2 | The merge queue/checks gate works end-to-end for Forgejo/Gitea: failed required Jenkins checks block with `409 check_failed` before any provider merge call, exact-head mismatch blocks with `MERGE_HEAD_MOVED`, green checks and mergeable review call provider merge and return merged SHA; already-merged review reconciles without a second provider call. | Backend unit tests in `mergeService.test.js`/`mergeQueueService.test.js` and provider tests pass; live local Gitea disposable repo rejects a wrong pinned head and merges a correct pinned head with matching `merge_commit_sha` and cleanup. |
| FR3 | Ticket detail renders a human Merge action when the ticket is `status=review` / `phase=human_approval` with a `reviewedSha` and the user has `TICKET_STATUS_CHANGE`; clicking it calls the existing merge route with `expectedHeadSha=reviewedSha`, shows pending state, success (merged/already-merged/SHA) or blocked error details, and never performs a provider-specific call. Non-authorized/non-approval tickets do not show the action. | Frontend Vitest tests assert visibility by phase/permission, API payload with exact SHA, success/queued/error display and refresh/hidden behavior; typecheck/build pass. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Merge authorization stays deterministic: only the backend gates and provider call execute after human approval/checks/head pin; no secret or provider credential reaches the browser/logs/errors and no model action can merge. | Route/service tests + token-free UI test; error text remains redacted/normalized and bounded. |
| NFR2 | Preserve existing GitHub/GitLab/unsupported-provider behavior and API/DB compatibility; no migration or breaking route response change. | Existing `mergeService`, `mergeQueueService`, `gitProviders`, route suites keep passing; full backend/frontend suites pass. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | No route shape change; merge route now succeeds for Gitea/Forgejo. | Route/controller tests |
| Database/migrations | None. | — |
| Frontend | Add typed merge wrapper and Merge button/state in ticket UI. | Vitest + typecheck/build |
| Agent/harness | No direct agent merge permission change; existing backend gates only. | Merge tests |
| Permissions/auth | Reuse `TICKET_STATUS_CHANGE` human gate; no new permission. | UI/route tests |
| Background jobs/external calls | New Gitea merge API call and post-merge read. | Provider tests + live |
| Downstream tickets | Enables Gitea merge/auto-merge follow-ups (`00` D3) and local drill. | fg-149/this suite |
| Rollback | Revert provider capability/merge method and UI action; no schema rollback. | git revert |

## Out of scope

- Local HTTP agent push, provider-neutral Gitea review comments, auto-merge
  enablement and branch auto-delete (`00` D1–D4).

## Dependencies

- Depends on: `fg-36` (merge lifecycle), `fg-57` (provider abstraction),
  `fg-140` (Jenkins checks), `fg-149` (local drill).
- Blocks: reliable local Forgejo/Gitea merge and local `verify-failure`.
