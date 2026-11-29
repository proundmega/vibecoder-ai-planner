# 01 — Requirements (fg-63)

> Status, deferred scope and user decisions live in `00_ARCHITECT_CHECKLIST.md`.
> This document owns the problem, goals, numbered requirements and acceptance.

## Problem

`fg-57`'s provider abstraction gives every project one `project_repos` row and
a provider-neutral review URL in `tickets.pr_url`. Review state is refreshed by
calling the provider (`GitProjectService.getReviewRequest`, the UI refresh, or
the harness) rather than by provider events.

Consequences:

- A human review that requests changes does not start the `fg-32` fix loop;
  the ticket remains `awaiting_review` until a poll notices it.
- A human merge is not reflected on the ticket (`tickets.pr_state` stays
  `open`), so adoption, dashboards and notifications lag or never fire.
- Every project that wants timely state must poll the provider, which wastes
  rate limit and misses short-lived events.
- There is no signed public surface for provider events; `008` created
  `tickets.pr_state` but nothing outside the API writes it.

## Goals

1. One signed webhook receiver for GitHub, Forgejo/Gitea and GitLab, resolved
   to a project repository by the URL path plus payload identity.
2. Per-repository secrets, encrypted at rest and rotatable by an owner or
   super admin.
3. Idempotent delivery processing with a durable audit row and no raw payload
   storage.
4. Provider-neutral normalization of review-request open/draft/reopen/close/
   merge and review-verdict events.
5. Keep `tickets.pr_state` accurate while leaving status/phase transitions to
   the merge lifecycle (`fg-36`).
6. Hand a human `changes_requested` verdict to the existing fix-loop policy
   (`FixDispatchService` + `FixRequestService`) instead of writing
   `tickets.review_state` directly.
7. Owner notification for merge, close and changes-requested events.

## Non-goals

- GitHub App-level webhooks (`D1`).
- Frontend setup/rotate/audit UI (`D2`).
- Ticket status, phase, adoption, merge queue or post-merge verification
  changes (`D3`, `fg-36`).
- Bitbucket or other providers (`D4`).
- Storing or replaying the raw webhook body, reviewer identities or emails.
- Replacing provider polling entirely; polling remains the fallback when a
  webhook is not configured or is lost.

## Functional requirements

- **FR1 — Secret lifecycle:** `POST /git/:projectId/repo/webhook/secret`
  (owner/super-admin) generates a 32-byte random secret, encrypts it into
  `project_repos.webhook_secret_encrypted`, and returns the plaintext once with
  the receiver URL. `GET /git/:projectId/repo/webhook` returns only
  `{ configured, webhookUrl }`. Rotation replaces the value atomically.
- **FR2 — Signed receiver:** `POST /v1/git/webhooks/:projectId` (or the mounted
  `/api/v1/git/webhooks/:projectId`) verifies the raw body:
  GitHub `X-Hub-Signature-256: sha256=<hex>`;
  Forgejo/Gitea `X-Gitea-Signature` or `X-Forgejo-Signature`;
  GitLab `X-Gitlab-Token` with a constant-time comparison. Missing/unknown
  provider, missing secret or bad signature → 401; malformed/oversized body →
  400/413; no ticket or delivery write.
- **FR3 — Idempotency and retry:** the provider delivery id
  (`X-GitHub-Delivery`, `X-Gitea-Delivery`/`X-Forgejo-Delivery`,
  `X-Gitlab-Event-UUID`) is unique per repository. A duplicate returns 200
  `{ duplicate: true }`; a `failed` row may be reprocessed by the same
  delivery id. Jobs are not queued; processing is a bounded database-only
  operation.
- **FR4 — Repository and ticket binding:** the event's repository identity
  must match the connected `project_repos` row (`owner/repo` for
  GitHub/Forgejo/Gitea, `path_with_namespace` for GitLab). The review is
  matched by normalized `pr_url`, then by head branch among tickets in that
  project only. No match → `ignored`.
- **FR5 — PR state sync:** map review events to `tickets.pr_state`:
  `opened`, `reopened`, `ready_for_review`, `synchronize` → `open`;
  `converted_to_draft` → `draft`; unmerged `closed` → `closed`;
  `merge`/`merged` → `merged`. Never change `tickets.status`,
  `tickets.phase`, `review_state`, adoption or the branch.
- **FR6 — Changes-requested handoff:** for a formal changes-requested verdict,
  resolve the ticket and call `FixDispatchService.assertCanCreate(ticketId,
  'human')` followed by `FixRequestService.createOrEnsure(ticketId,
  { feedback })`. `off` must return `409` from the policy and make no request;
  `manual`/`auto` create exactly one active request. Approval, comment and
  dismissal never create a request.
- **FR7 — Notifications:** merge, unmerged close and changes-requested events
  create one `NotificationService` entry for the project audience (owner plus
  `AGENT_READ` members). The message contains the provider label, review URL and
  state only; reviewer identity and raw payload are excluded.
- **FR8 — Audit row:** `git_webhook_deliveries` records `repo_id`,
  `project_id`, `provider`, `delivery_id`, `event`, `action`, `outcome`,
  `ticket_id`, `review_number`, `event_at`, `payload_sha256`, `received_at`
  and `processed_at`. Outcomes are `received`, `applied`, `ignored`,
  `failed`; duplicate deliveries add no row; raw bodies are never stored.

## Non-functional requirements

- **NFR1 — Verification boundary:** the raw body is captured before JSON
  parsing and capped at 1 MiB; HMAC/token comparisons are constant-time; JSON
  parsing happens only after verification.
- **NFR2 — Replay and ordering:** delivery ids are idempotent; events carry a
  provider timestamp and an older accepted event cannot regress a newer
  `pr_state` for the same review, except that a terminal merge/close with a
  newer timestamp wins. Static-secret replay remains documented residual risk
  (`D7`).
- **NFR3 — Bounded and fail-closed:** the handler performs no provider I/O,
  opens no long transaction across network work, returns 401 for missing or
  undecryptable secrets, and returns 5xx only when the provider should retry.
- **NFR4 — Secret hygiene:** plaintext secrets appear only in the one rotate
  response; logs, metrics, errors, notifications and the delivery table never
  contain the secret, token, signature or raw payload.

## Acceptance criteria

1. An owner can rotate a secret and sees the receiver URL and plaintext once;
   a member and a non-owner project admin are refused.
2. Valid GitHub, Forgejo/Gitea and GitLab fixtures verify; wrong/missing
   signatures and a 1 MiB+ body are rejected without writes.
3. Replaying the same delivery id does not duplicate a ticket update; a failed
   delivery is retried once its row is `failed`.
4. A payload naming another repository or project is `ignored`.
5. Open/draft/close/merge events update `pr_state` and never change ticket
   status or phase.
6. A changes-requested event creates a fix request only when the fix-loop policy
   allows it, and no event writes `review_state` directly.
7. Merge/close/changes-requested notify the project audience without secret or raw payload.
8. The delivery table has one row per accepted delivery with the documented
   fields and no raw body.
9. `node planning/check-planning.js` passes; backend unit and integration
   suites stay green.

## Out of scope

See `00_ARCHITECT_CHECKLIST.md` → Deferred register. This document does not keep
a copy.
