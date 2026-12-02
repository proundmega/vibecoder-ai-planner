---
id: "fg-67"
title: "Confirm a Revert Merge and Close the Incident"
status: done
priority: "P1"
effort: "Small"
scope: "Backend"
created: "2026-12-02"
updated: "2026-12-02"
pr: 338
branch: "feat/fg-64-revert-confirmation"
depends_on: ["fg-36", "fg-63"]
---

# 00 — Confirm a Revert Merge and Close the Incident (fg-67)

> Lightweight suite: a small backend follow-up with no API/DB migration,
> auth/permission, or agent-boundary change. Use the full templates when any of
> those apply.

> Renumbered from `fg-64` to `fg-67` in the closeout to avoid a collision with
> the webhook settings suite (PR #334), which was then at `fg-64`. PR #334 later
> renumbered to `fg-66`; that series now has its own `fg-66` collision with
> #339 and needs separate coordination. This closeout still frees `fg-64` and
> leaves `fg-67` unique. The implementation branch and the merged PR retain
> their historical `fg-64` names.

## Why this ticket exists

fg-36d2 opens a revert PR/MR and leaves the incident in `rollback_requested`
with the revert URL (fg-36 D16). Nothing confirms that the revert actually
merged, so the incident never becomes `rolled_back`; if the revert is closed
without merging, the incident also stays `rollback_requested` and a retry is
blocked by the recorded URL. This ticket reconciles those active incidents on
the existing post-merge sweep.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A `rollback_requested` incident whose revert PR/MR is merged becomes `rolled_back`. | The incident records `rolled_back_at` and `closed_at`, clears `rollback_error`, writes one deduped `audit.rollback`, and leaves the ticket `reverted`/`in_progress`. |
| FR2 | A revert closed without merging returns the incident to `open` so a new rollback can be requested. | `rollback_url`, `rollback_commit_sha` and `rollback_requested_at` are cleared, `rollback_error` explains the close, and one audit event records the reopen. |
| NFR1 | Reconciliation is bounded and idempotent. | At most `limit` active incidents are processed; only `status='rollback_requested'` rows with a URL are considered; a terminal row is not updated twice; two sweeps/update races cannot double-complete or double-audit. |
| NFR2 | Provider failures and unknown states do not lose the rollback. | A read error is counted and logged, the incident keeps its URL/status, and a later sweep retries; an open/draft revert is left untouched. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The revert PR/MR can be read by review number through the existing provider `getReviewRequest`. | The suite falls back to the webhook path (D2) or manual closure. | GitHub/GitLab provider tests; Forgejo never reaches here because it cannot open a revert. |
| A2 | The incident's `rollback_url` ends in the provider review number and `provider` is recorded. | A malformed URL is skipped and counted as an error. | Unit test for a malformed URL. |
| A3 | Running on the existing `MERGE_VERIFY_INTERVAL_SECONDS` tick is acceptable (default 300s). | Operators can set it to `0`, which also disables this reconciler. | `index.js` wiring test/manual check. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API, DB, auth, permissions, agent | n/a — no new route, migration or credential; existing service account permissions | readiness gate |
| Backend services | `PostMergeRollbackService.reconcile`, `GitProjectService.getReviewRequestByNumber`, the existing sweep tick | `postMergeRollbackService.test.js`, integration |
| Rollback | revert the change | git revert |

## Readiness gate (before implementation)

- [x] Scope is backend-only and the root cause is understood
- [x] Every requirement above has a testable acceptance statement
- [x] Assumptions are listed with a validation path
- [x] The verification command/test is identified
- [x] No API, database, auth, migration or agent-boundary change is involved

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #338 | ☑ |
| Implementation completed | `2c596c0b`, reviewed at `cce891c`, squash-merged as `91c5b1c8` (#338) | ☑ |
| Verification results | `03` Results (backend 2678; real PG 272, 1 skipped; frontend 636) | ☑ |
| Suite closeout | #341; renumbered `fg-64` → `fg-67` and moved to `DONE/` | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Completion notification after the revert merges | self | UX | add a notification type if the bell should announce `rolled_back` | open |
| D2 | Webhook-driven immediate completion instead of polling | self | Operations | bind the revert PR/MR to the incident in `GitWebhookService`; polling remains the fallback | open |
| D3 | Automatic ticket cleanup after the revert merges | self | Product | keep `reverted`/`in_progress` until a human rewrites or closes the ticket | open |
| D4 | Reconcile throughput and provider backoff (20 sequential reads per tick) | self | Operations | parallelize with a bounded pool or add backoff if the active-incident backlog grows | open |
| D5 | Ticket `pr_state` after a revert closes unmerged | review | Product | the incident reopens but the ticket keeps `pr_state='reverted'`; restore/clear it or document it as intentional | open |
| D6 | Shared sweep documentation | review | Developer experience | mention in `.env.example` that `MERGE_VERIFY_INTERVAL_SECONDS=0` also stops rollback reconciliation | open |
| D7 | Null provider read test | review | Testing | cover `getReviewRequestByNumber` returning `null` in `reconcile` (handled but only the throw path is tested) | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Revert closed without merging | reopen the incident / keep it requested / close it | Reopen with an error so a new rollback can be requested | Default (no answer needed) |
