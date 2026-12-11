# 01 — Requirement (fg-138)

> **Owns:** problem, goals, numbered requirements, acceptance.
> **Not here:** design (`02`), verification matrix (`03`), deferred table
> (`00`).

## Problem

The fg-31 reviewer exists but has no caller:

- `AgentApp` builds the legacy `ReviewProcessor` and never reads `ReviewMode`.
- The backend has no review-attempt routes, so the agent cannot start or
  complete `ticket_review_attempts` or persist findings.
- There is no `POST /tickets/:id/phases/reconcile`, and the ticket list cannot
  filter by `phase`, so a harness reviewer cannot distinguish a ticket in
  `review` from one waiting in `human_approval` (both have `status=review`).

Without this wiring the opencode review harness cannot run, the mergeability
gate added by fg-137 has no production caller, and the human-approval phase can
never be reached from an agent build.

## Goals

1. Make `status=review&phase=review` the only review queue.
2. Let an authorised reviewer reconcile the phase safely and idempotently.
3. Persist attempt/finding evidence through the backend over HTTP.
4. Select the harness reviewer with `REVIEW_HARNESS_MODE`, keeping legacy the
   default and shadow mode write-free.
5. Run the review end to end: prompt, disposable workspace, supervisor
   verification, structured findings, COMMENT review and phase decision.
6. Fail closed and stay retryable on every transient failure.

## Non-goals

- Changing the reviewer's model, prompt schema or verification policy.
- Enabling GitHub `APPROVE`/`REQUEST_CHANGES` (deferred D1).
- Inline PR comments (deferred D2).
- Removing the legacy reviewer before dogfood parity (deferred D3).

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `GET /tickets/project/:id?status=review&phase=review` returns only tickets whose status and phase both match; the phase filter is optional, validated against the shared phase set, and requires `status` (a lone `phase` is rejected instead of silently ignored). The harness uses the phase-scoped list; plain legacy keeps the status-only list so existing builds are not dropped. | Route tests assert status+phase are forwarded and an unknown phase is rejected with 400; the list model adds `phase = $3` only when a phase is supplied; a lone `phase` returns 400; agent tests assert the harness polls the phase-scoped list and plain legacy does not. |
| FR2 | `POST /tickets/:id/phases/reconcile` sets `phase=review` when the ticket already reports `status=review` and its phase is `draft`, `planning`, `plan_approved`, `assigned` or `in_progress`. It is idempotent when the phase is already `review`, records a `ticket_phases` row with the caller's actor, and rejects any other status or phase with 409. | Service tests cover draft→review, already-review, non-review status, approval/terminal/blocked phases, and a missing ticket; route tests cover agent/human actor derivation, 409 and a malformed id. |
| FR3 | Reviewer attempt routes start (or reuse an open attempt for) a reviewed SHA, report an existing completed attempt, complete with verdict/verification/findings/GitHub review id/usage, and mark a failed attempt with a reason. A completed attempt stays unique per (ticket, SHA, pass). | Route/service tests: a started attempt is reused for the same SHA, a completed attempt is reported instead of a new start, concurrent starts cannot create two open attempts, completion writes findings and completes in one transaction idempotently, failure is retryable. |
| FR4 | `REVIEW_HARNESS_MODE=legacy` (default) keeps the legacy reviewer; `opencode` runs the harness reviewer. `REVIEW_LEGACY_SHADOW=true` suppresses legacy status writes, including after a provider refresh. | Agent tests assert the selected processor per mode, that shadow mode performs no status update, and that a provider rotation rebuilds both reviewers with the same flags. |
| FR5 | The harness reviewer lists only phase-scoped review tickets with a PR, reconciles the phase, clones the PR head into a disposable workspace, runs supervisor verification, parses structured findings and publishes a COMMENT review against the reviewed SHA. | Agent tests assert the workspace is cloned at the head SHA, verification and publishing run in order, and the review body carries the attempt marker. |
| FR6 | An `approve` after reconciliation moves `review → human_approval`; `request_changes` calls the fg-32 handoff; `comment` and every failure stay in `review`. No path transitions to `done`. | Agent tests assert the phase client calls for approve/request_changes/comment/failure, that the completing attempt id reaches the approve transition, and that `done` is never requested; the backend route rejects an agent approval without a completed attempt. |
| FR7 | Transient failures (missing PR/head, mergeability `conflict|draft|unknown`, head moved, verification/harness failure) leave the ticket in `review` and are retried; a head-moved or review failure records a failed attempt with a redacted reason, while an uncertain publish keeps the attempt open so the retry adopts the marker instead of posting twice. Post-completion phase/fix side effects are retried for a completed attempt. | Agent tests assert skipped/failed outcomes write no completed attempt, do not publish and do not transition the phase; a head-moved publish fails the attempt, an uncertain publish leaves it open, and completed request_changes/approve attempts retry their idempotent side effects. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | With the default `legacy` mode the agent's behaviour is unchanged. | Existing legacy reviewer tests pass; the harness is not constructed. |
| NFR2 | No secret reaches a prompt, log, attempt or message; reasons are redacted before storage. | Redaction tests cover the secret redactor on review reasons and published bodies. |
| NFR3 | The reviewer never commits, pushes or merges and never publishes the disposable workspace. | Agent test asserts the supervisor performs no publish step after a review. |
| NFR4 | New routes regenerate `backend/src/api/openapi-generated.json` and the frontend client; no hand-written contract drift. | The generators run clean and the contract test passes. |

## In scope

- Phase filter and reconciliation.
- Review attempt/finding HTTP surface.
- Agent `ReviewWorker` and `AgentApp` mode selection.
- Tests, generated contract and docs.

## Out of scope

Summarised only; the authoritative list is `00` → Deferred register.

- Reviewer identity for approve/request-changes — D1.
- Inline comments — D2.
- Legacy removal — D3.
- Cost dashboards — D4.

## Dependencies

- `fg-31` — reviewer components (`ReviewTicketProcessor`, `ReviewMode`,
  `GitHubReviewService`, `ReviewPhaseReconciler`).
- `fg-32` — `POST /tickets/:id/review/request-changes` handoff.
- `fg-36` / `fg-137` — mergeability state and the processor gate.
- Consumes: migration 062/082 attempt/finding tables.
