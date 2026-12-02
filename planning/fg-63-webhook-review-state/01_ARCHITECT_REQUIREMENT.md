# 01 — Requirements (fg-63)

> Status, evidence, readiness, deferred scope and decisions live in
> `00_ARCHITECT_CHECKLIST.md`. This document owns the numbered requirements,
> acceptance criteria, assumptions and change impact.

## Problem

`fg-57`'s provider abstraction gives every project one `project_repos` row per
provider and a provider-neutral review URL in `tickets.pr_url`. Review state is
refreshed by calling the provider rather than by provider events.

Consequences:

- A human changes-requested review does not start the `fg-32` fix loop; the
  ticket remains `awaiting_review` until a poll notices it.
- A human merge is not reflected in `tickets.pr_state`, so adoption,
  dashboards and notifications lag or never fire.
- Every project that wants timely state must poll the provider, which wastes
  rate limit and misses short-lived events.
- There is no signed public surface for provider events; `008` created
  `tickets.pr_state` but nothing outside the API writes it.

## Goals

1. One signed webhook receiver for GitHub, Forgejo/Gitea and GitLab, resolved to
   a specific `(project_id, provider)` row.
2. Per-repository secrets, encrypted at rest and rotatable by an owner or super
   admin.
3. Idempotent delivery processing with a durable audit row and no raw payload
   storage.
4. Provider-neutral normalization of review-request open/draft/reopen/close/
   merge and review-verdict events.
5. Keep `tickets.pr_state` accurate for `pr_state` events while leaving ticket
   status/phase to the merge lifecycle (`fg-36`).
6. Hand a human `changes_requested` verdict to the existing fix-loop policy
   (`FixDispatchService` + `FixRequestService`) instead of writing
   `tickets.review_state` directly.
7. Notify the project audience for merge, close and changes-requested events.

## Non-goals

- GitHub App-level webhooks (`D1`).
- Frontend setup/rotate/audit UI (`D2`).
- Automatic ticket status/phase changes on merge (`D3`, `fg-36`).
- Bitbucket or other providers (`D4`).
- Storing or replaying the raw webhook body, reviewer identities or emails.
- Replacing provider polling entirely; polling remains the fallback when a
  webhook is not configured or is lost.

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A project owner or super admin can generate and rotate one webhook secret for a specific `(project, provider)` repository row; the secret is encrypted at rest and returned in plaintext once. | `POST /git/:projectId/repo/:provider/webhook/secret` stores a new encrypted value and returns `{ secret, webhookUrl, provider }` once; `GET /git/:projectId/repo/:provider/webhook` returns only `{ configured, webhookUrl, provider, createdAt }`; a member and a non-owner project admin are refused; a project with GitHub and Forgejo rows rotates each independently. |
| FR2 | The receiver accepts GitHub, Forgejo/Gitea and GitLab webhooks only after provider-specific verification over the raw body. | `POST /api/v1/git/webhooks/:projectId/:provider` verifies GitHub/Forgejo/Gitea HMAC-SHA256 or the GitLab token; a missing/wrong signature returns 401 and writes no delivery or ticket row; a valid signature with invalid JSON returns 400 and records a `failed` delivery with no ticket write; a body over 1 MiB returns 413 and writes no row. |
| FR3 | A provider delivery is processed at most once and a failed delivery can be retried. | A repeated delivery id returns 200 without a second row or ticket write; a processing error returns 500 with the row `failed`; a retry of that delivery id reprocesses it. |
| FR4 | An event can change only the repository and project that own it. | A payload for another `owner/repo`/`path_with_namespace`, or a ticket whose `pr_url`/branch is outside the connected project, is recorded as `ignored` with no ticket update; two connected providers do not share a secret or match. |
| FR5 | Review-request open, draft, reopen, close and merge events keep `tickets.pr_state` accurate without changing ticket status, phase or `review_state`. | `opened`/`reopened`/`synchronize` with `draft=false → open`; `converted_to_draft` or a draft open/sync → `draft`; unmerged close → `closed`; merge → `merged`; `tickets.status`, `tickets.phase` and `tickets.review_state` are unchanged by the `pr_state` path. |
| FR6 | A human `changes_requested` review starts a fix request only through the existing fix-loop policy, and that transition is the only path that may change status/phase/`review_state`. | With `fix_loop_mode=manual/auto` a changes-requested event creates exactly one fix request through `FixDispatchService`/`FixRequestService`; `off` makes no request; approval/comment/dismissal never create one; the handoff passes a precomputed branch/SHA; it makes no provider call. The review commit (`review.commit_id` or the provider equivalent) is trusted when it is the current PR head, so a second changes-requested review on a new commit starts the next fix round; a review on an older head, or an event older than the latest completed attempt, is `review_base_moved`. The latest completed attempt/ticket cache is only the fallback when the provider omits the review SHA, and a completed attempt matching the review SHA supplies its own round. The fix request feedback/prompt contains the actual review body/findings redacted and bounded, plus the review URL/number so a truncated body can be opened; a provider that omits the body still gets the URL/number. A provider review is the human trigger, so the request is human-sourced and both `manual` and `auto` are intentional. |
| FR7 | Merge, close and every matched changes-requested event notify the project audience without leaking payload or secret data. | The owner and `AGENT_READ` members receive one `git_review` notification stating the provider, review URL, derived state/action and reason only; a changes-requested event whose fix handoff is `ignored` (`fix_loop_off`, `missing_review_head`, `ticket_not_in_review`, `review_base_moved`, `fix_request_exists`) still notifies once with that reason, and creates no fix request or state change; no secret, token, raw body or reviewer email is stored or logged. |
| FR8 | Every accepted delivery is auditable and bounded. | `git_webhook_deliveries` records provider, event, action, outcome, ticket, PR identity, event time and a SHA-256 of the body, but not the body; a signature-valid but unsupported event is recorded as `ignored` with `error_code='unsupported_event'`; duplicate deliveries add no row; retention/pruning is D8. |

## Security and reliability requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Verification happens before JSON parsing and uses constant-time comparison; the body is capped at 1 MiB. | A 1 MiB+ body returns 413 before parsing; invalid signatures never reach JSON parsing or the database; comparisons use `crypto.timingSafeEqual`; malformed JSON after a valid signature is parsed only after verification and records no ticket write. |
| NFR2 | Replay and out-of-order events cannot regress `pr_state`. | A delivery id is idempotent; an older non-terminal event for the same review is ignored; a newer terminal merge/close wins; static-secret replay is documented as residual risk (D7) and still cannot bypass repository binding. |
| NFR3 | The receiver performs no provider I/O and fails closed. | No outbound request is made on either the `pr_state` path or the changes-requested handoff (the handoff passes a precomputed `branchResolution`); a missing/undecryptable secret returns 401 and writes nothing; a database failure returns 500 for provider retry. |
| NFR4 | Secrets are never exposed. | Secrets are absent from logs, metrics, error responses, notifications and the delivery table; the rotate response is the only plaintext copy. |

## Acceptance criteria

1. An owner rotates a secret for a chosen provider and sees the receiver URL and
   plaintext once; a member and a non-owner project admin are refused; a project
   with two providers keeps two independent secrets.
2. Valid GitHub, Forgejo/Gitea and GitLab fixtures verify; wrong/missing
   signatures are rejected without writes; a 1 MiB+ body is rejected; invalid
   JSON after a valid signature records `failed` and writes no ticket.
3. Replaying the same delivery id does not duplicate a ticket update; a failed
   delivery is retried once its row is `failed`.
4. A payload naming another repository or project is `ignored`, and two
   connected providers cannot cross-match.
5. Open/draft/close/merge events update `pr_state` and leave status/phase/
   `review_state` unchanged on that path.
6. A changes-requested event creates a fix request only when the policy allows
   it, uses the fg-32 transition (which changes status/phase/review_state), uses
   the review commit as the reviewed SHA even when the PR head advanced, and
   makes no provider call; approval/comment/dismissal never create one.
7. Merge/close/changes-requested notify the project audience with provider,
   review URL, derived state/action and reason, without secret or raw payload;
   an ignored changes-requested handoff still notifies once with its reason.
8. The delivery table has one row per accepted delivery with the documented
   fields and no raw body; a rollback keeps existing `git_review` notifications.
9. `node planning/check-planning.js` passes; backend unit and integration
   suites stay green.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | GitHub, Forgejo/Gitea and GitLab send a stable delivery id and event timestamp for these hooks. | Fall back to `sha256(rawBody)` as the delivery id and `received_at` as the event time; identical bodies dedupe, but distinct replays of the same body are not distinguishable. Documented in `02` → verification contract. | Provider fixtures; fallback unit test. |
| A2 | The connected `repo_url` plus provider identity yields the payload's `owner/repo` (GitHub/Forgejo) or `path_with_namespace` (GitLab), including nested GitLab groups. | The event is `ignored`; it is never applied to another project. | Provider URL/payload tests. |
| A3 | `fg-32` owns fix-loop policy, `review_state` and the fix transition; `fg-36` owns merge-driven status/phase changes. | A direct write would race those suites. The webhook’s direct ticket write is only `pr_state`; the fg-32 handoff owns its fix transition, and fg-36 still owns merge-driven status/phase. | `FixDispatchService`, `FixRequestService`, `fg-36` requirements. |
| A4 | A per-repository secret is acceptable for phase 1; GitHub App-level webhooks are not required for the pilot. | GitHub App installations need an app secret; that remains D1. | Decisions table. |
| A5 | A review event carries enough branch/SHA data, or the ticket cache has it, to build a fix request without a provider call. | If neither is available, the handoff is `ignored` and polling remains the fallback; no provider call is made from the receiver. | Fixture with/without head SHA; cache-precondition test. |
| A6 | Forgejo/Gitea event names and fields (`pull_request_sync`, `pull_request edited`, `pull_request_review_rejected`, `review.type`) may differ from GitHub; if a verdict or draft transition is not carried, polling detects it. | Forgejo changes-requested/draft handoff waits for the B1b/phase C smoke or polling; PR merge still works. | D9 real-server fixtures. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Add owner/super-admin secret routes under `/:provider` and a signature-verified receiver at `/git/webhooks/:projectId/:provider`. | `02` → secret lifecycle; `03` matrix. |
| Database/migrations | Add `project_repos` secret columns, `git_webhook_deliveries`, and the `git_review` notification type with a non-destructive rollback. | `02` → data model/rollback; migration test. |
| Frontend | No phase 1 change; setup/audit UI is D2. | `00` deferred register. |
| Agent/harness | None. | n/a |
| Permissions/auth | Secret generation/rotation is owner/super-admin only; the receiver is unauthenticated by design and authorized by signature + repository binding. | `fg-62` read gate; `gitController.requireProjectAccess`. |
| Background jobs/external calls | No queue and no provider call in the receiver; the fix handoff uses a precomputed branch/SHA. Retention job is D8. | `02` → security/failure modes. |
| Downstream tickets | `fg-32` review/fix ownership and `fg-36` merge lifecycle are preserved; D10 closes in `fg-57`. | `00` ownership boundaries. |
| Rollback | Set `GIT_WEBHOOKS_ENABLED=false`; the 069 rollback drops the new table/columns and keeps the extended notification check and existing `git_review` rows (non-destructive). | `02` → rollout/rollback; rollback test. |

## Out of scope

See `00_ARCHITECT_CHECKLIST.md` → Deferred register. This document does not keep
a copy of that table.
