---
id: "fg-111"
title: "Classify More Provider Failures as Retryable"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "medium"
created: "2026-12-06"
updated: "2026-12-06"
pr: 449
branch: "feat/fg-111-retryable-provider-failures"
depends_on: ["fg-82"]
---

# 00 — Classify More Provider Failures as Retryable (fg-111)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-82` requeues a merge-queue failure only when its provider wrapper sets
`details.retryable = true`. The wrappers currently treat 429 and 5xx as
retryable, but a request timeout (408/425) and a GitHub secondary rate limit
(403 with a rate-limit message) are still terminal even though they are
transient. `fg-82` D1 asks for a broader, explicit classification. This ticket
adds one shared helper and applies it to the GitHub and GitLab classifiers.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A shared classifier treats 408, 425, 429 and every 5xx as retryable, and a 403 only when its text names a rate limit; 400/401/403-permission/404/409/422 and a missing status stay non-retryable. | A table test covers every accepted and rejected status, including the 403 split. |
| FR2 | The GitHub update, merge, revert and checks classifiers use the shared helper; the existing `status == null` retryability for merge/revert/checks is preserved. | A merge 408, a merge 403 rate limit and a non-rate-limit 403 are classified as expected; the existing 5xx/conflict tests still pass. |
| FR3 | The GitLab merge, revert and checks classifiers use the shared helper. | A GitLab merge 408 is retryable; the existing conflict and 5xx tests still pass. |
| NFR1 | No queue schema, route, env, frontend or agent change. The retry cap/backoff and every non-retryable path are unchanged. | The existing merge-queue and provider suites pass; the new tests assert non-retryable cases stay terminal. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | 408 and 425 are transient transport/timeout responses. | A repeated timeout would retry up to the existing cap. | Both are HTTP-defined transient failures; the queue cap still bounds the work. |
| A2 | A GitHub 403 whose message names a rate limit is throttling, not a permission denial. | A permission error could consume the retry budget. | The message check is narrow (`/rate limit/i`); a plain 403 stays terminal. |
| A3 | Forgejo/Gitea do not expose the same typed provider errors, so they stay out of this ticket. | Those providers keep today’s behavior. | Recorded as D1. |

## Change impact

`backend/src/providers/retryable.js` (new), the GitHub and GitLab classifier
calls, provider tests and this suite. No database schema, route, env, frontend
or agent-boundary change.

Failure modes and security:

- A permanent 403 is not retried unless its text explicitly mentions a rate
  limit; a 409/422 conflict is still intercepted by the conflict classifiers.
- The existing attempt cap and exponential backoff bound a repeated transient
  failure.
- No credentials, audit rows or error details are added to responses.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database schema, migration, auth-model or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #449 (plan and implementation together), merged `6a8e38cc` | ☑ |
| Implementation completed | `91475bfc` (feature commit; final head `79f84bd8`) | ☑ |
| Verification results | `03` → Results (merged master 203/2888; closeout head 203/2890; targeted 122/122; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Apply the same retry classification to the Forgejo/Gitea provider | self | Reliability | follow-up | open |
| D2 | Make the retryable status set configurable if operators need a narrower/wider policy | self | Operations | follow-up | open |
| D3 | Distinguish a moved-head 409 from a permanent conflict (already handled by the conflict classifiers) | self | Reliability | — | done (409 maps to MergeHeadMovedError/ConflictError; no separate retry path) |

## Decisions needed from the user

*None; 408/425 and GitHub rate-limit 403s are the conservative transient set.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
