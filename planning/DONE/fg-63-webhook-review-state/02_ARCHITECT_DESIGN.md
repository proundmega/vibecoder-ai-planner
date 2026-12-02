# 02 — Design (fg-63)

> Requirements, assumptions and change impact are owned by
> `01_ARCHITECT_REQUIREMENT.md`. Status, deferred scope and decisions are owned
> by `00_ARCHITECT_CHECKLIST.md`. This document owns the current-state audit,
> design, data model, failure/security analysis and rollout.

## Current-state audit

| Area | Current behaviour | Evidence |
|---|---|---|
| Repository rows | One row per `(project_id, provider)` with encrypted token/SSH key; no webhook secret | `backend/src/migrations/007_project_repos.sql`, `063_git_provider.sql` |
| Review URLs | `tickets.pr_url` stores the provider review URL; `pr_state` defaults to `open` | `008_ticket_repo_fields.sql`, `GitProjectService.createReviewRequest` |
| Review reads | UI/agent polls `GitProjectService.getReviewRequest`/`listReviewRequests`; Forgejo/Gitea has no `getReviewRequest` | `backend/src/providers/git/forgejo.js:475`, `gitlab.js:423`, `github.js:75` |
| Review/fix cache | `tickets.review_state`, `review_round`, `reviewed_sha` are written by `fg-32` services | `064_ticket_fix_requests.sql`, `FixRequestService`, `FixCompletionService` |
| Fix dispatch | `FixDispatchService.assertCanCreate(ticketId, 'human')` enforces `fix_loop_mode`; `FixRequestService.createOrEnsure` creates one active request | `backend/src/services/FixDispatchService.js`, `FixRequestService.js` |
| Branch/SHA resolution | `FixRequestService.preResolve` calls `FixBranchResolver.resolve`, which calls `GitProjectService.getReviewRequest` when `pr_url` is set (provider HTTP) | `FixRequestService.createOrEnsure`/`preResolve`, `FixBranchResolver.resolve` |
| Body parsing | Global `express.json()` before the routers | `backend/src/index.js:48` |
| Owner check | Git **reads** are owner/super admin; **connect** also accepts `PROJECT_MANAGE_MEMBERS` | `backend/src/controllers/gitController.js:34`, `GitProjectService.js:21-30` |
| Notifications | Fixed type list `question/run_succeeded/run_failed/budget_exceeded`; owner + `AGENT_READ` recipients | `backend/src/services/NotificationService.js`, `060_ticket_questions_notifications.sql` |

The gap is the inbound path: nothing verifies a provider signature, records a
delivery, or turns a human verdict into a fix request. Forgejo/Gitea also lacks
a review-state read, so polling cannot see a verdict until the PR list refresh.

## Design summary

```
GitHub / Forgejo / GitLab
        │  POST /api/v1/git/webhooks/:projectId/:provider
        ▼
raw-body middleware (1 MiB, before express.json)
        ▼
GitWebhookService.receive(projectId, provider, headers, rawBody)
  1 resolve (project_id, provider) row + decrypt secret
  2 provider.verifyWebhook(headers, rawBody, secret)
  3 JSON.parse only after verification
  4 provider.normalizeWebhookEvent(headers, payload)
  5 insert delivery (idempotent, repository-bound)
  6 match ticket by pr_url/branch (project-scoped)
  7 apply pr_state; on changes-requested build a branchResolution and call fg-32
  8 notify; update delivery outcome
        ▼
JSON response (200 applied/ignored/duplicate; an in-flight duplicate reports outcome `received` with `duplicate: true`; 400/401/413/500)
```

The handler makes no provider calls and opens no long transaction around
network work. Every mutation requires a valid signature and a matching
repository row.

## Data model

### `project_repos` additions (migration 069)

```sql
ALTER TABLE project_repos
  ADD COLUMN IF NOT EXISTS webhook_secret_encrypted TEXT,
  ADD COLUMN IF NOT EXISTS webhook_secret_created_at TIMESTAMPTZ;
```

The secret is generated with `crypto.randomBytes(32).toString('hex')` and stored
with `utils/crypto.encrypt`. It is nullable so existing rows keep working; a
request for a row without a secret fails closed (401). The `(project_id,
provider)` unique key already supports one secret per provider.

### `git_webhook_deliveries`

```sql
CREATE TABLE IF NOT EXISTS git_webhook_deliveries (
  id BIGSERIAL PRIMARY KEY,
  repo_id BIGINT NOT NULL REFERENCES project_repos(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  provider VARCHAR(20) NOT NULL,
  delivery_id TEXT NOT NULL,
  event TEXT NOT NULL,
  action TEXT,
  outcome TEXT NOT NULL DEFAULT 'received'
    CHECK (outcome IN ('received', 'applied', 'ignored', 'failed')),
  ticket_id BIGINT REFERENCES tickets(id) ON DELETE SET NULL,
  review_number INTEGER,
  event_at TIMESTAMPTZ,
  payload_sha256 CHAR(64) NOT NULL,
  error_code TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  CONSTRAINT git_webhook_delivery_unique UNIQUE (repo_id, delivery_id)
);
CREATE INDEX IF NOT EXISTS idx_git_webhook_deliveries_project
  ON git_webhook_deliveries (project_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_git_webhook_deliveries_ticket
  ON git_webhook_deliveries (ticket_id, event_at DESC);
```

No raw payload, headers, signature, reviewer identity or email is stored.
`payload_sha256` is a diagnostic correlation hash only. A duplicate delivery
returns the original outcome and adds no row; a stored `received` delivery is
treated as a duplicate (the first request may still be in flight), while a
`failed` delivery is retried.

### Notifications

Migration 069 extends the `notifications.type` check with `git_review`:

```sql
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('question','run_succeeded','run_failed','budget_exceeded','git_review'));
```

The service gains `createForGitEvent`. Payload carries
`{ provider, reviewUrl, state, action }` only.

## Secret lifecycle and provider selection

- `POST /git/:projectId/repo/:provider/webhook/secret` (verifyToken,
  owner/super-admin): validate `provider` with
  `gitProviders.normalizeProviderId`, resolve the exact `(project_id,
  provider)` row, generate/encrypt, return `{ secret, webhookUrl, provider }`
  once.
- `GET /git/:projectId/repo/:provider/webhook` (same gate): return
  `{ configured, webhookUrl, provider, createdAt }`, never the secret.
- Both routes use `requireProjectAccess`; `PROJECT_MANAGE_MEMBERS` alone is not
  enough for these Git reads/secret operations (matching `fg-62`). The service
  `rotateWebhookSecret` also fetches the project for a direct 404;
  `getWebhookInfo` relies on the route's project check and does not duplicate
  that query.
- A2 derives the fallback URL with `req.protocol`/`req.get('host')` under the
  configured `TRUST_PROXY` policy (the same policy as the rest of the API);
  `GIT_WEBHOOK_BASE_URL` wins when set. Do not trust arbitrary
  `X-Forwarded-*` headers without that policy. The fallback reads only
  `req.get('host')`, never `X-Forwarded-Host`, so production deployments
  behind a proxy that rewrites only `X-Forwarded-Host` must set
  `GIT_WEBHOOK_BASE_URL` or the URL can point at an internal host.
- The receiver path also carries `:provider`, so it resolves the exact row and
  never falls back to `getRepo`'s newest-active default. Unknown/`local`
  provider returns 401.
- `webhookUrl` is `GIT_WEBHOOK_BASE_URL` +
  `/api/v1/git/webhooks/:projectId/:provider` when the env is set; otherwise it
  is derived from the request (`req.protocol`, `req.get('host')`) under the
  existing trust-proxy policy.
- Rotation replaces the ciphertext in one statement; in-flight deliveries
  signed with the old secret fail (D5 covers a grace window).

## Provider verification contract

A provider optionally implements:

```js
verifyWebhook(headers, rawBody, secret) -> boolean
normalizeWebhookEvent(headers, payload) -> {
  deliveryId, event, action, eventAt,
  repository, number, url, headBranch, headSha, baseBranch,
  reviewedSha,           // review.commit_id for review events; headSha for PR events
  reviewBody,            // review.body (GitHub) / review.content|body (Forgejo/Gitea)
  state,                 // open|draft|closed|merged|review
  reviewDecision         // approved|changes_requested|commented|null
} | null
```

| Provider | Signature | Delivery id | Event header |
|---|---|---|---|
| GitHub | `X-Hub-Signature-256: sha256=<hex>` HMAC-SHA256 over the raw body | `X-GitHub-Delivery` | `X-GitHub-Event` |
| Forgejo/Gitea | `X-Forgejo-Signature` or `X-Gitea-Signature`, hex HMAC-SHA256 | `X-Forgejo-Delivery` / `X-Gitea-Delivery` | `X-Forgejo-Event` / `X-Gitea-Event`; review types in `X-Forgejo-Event-Type`/`X-Gitea-Event-Type` |
| GitLab | `X-Gitlab-Token` constant-time equality (no HMAC) | `X-Gitlab-Event-UUID` | `X-Gitlab-Event` |

If a provider does not implement the methods, the receiver returns 401
(`WEBHOOK_UNSUPPORTED`) rather than trusting the payload. The receiver gates on
`supportsWebhookIngestion` (the flag **and** both methods), not
`supportsWebhooks` alone: a provider can advertise the flag while a method is
missing or still unimplemented, so the flag by itself would trust it. `local`
rejects webhooks entirely.

`reviewedSha` is the commit the review applies to, not the current PR head: GitHub uses `review.commit_id`; Forgejo/Gitea use the top-level `commit_id` (with `review.type`); GitLab uses `object_attributes.last_commit.id` or `merge_request.last_commit.id`. Forgejo 9.0.3 sends an **empty** top-level `commit_id` even when the review stores one, and omits `review.commit_id`; an empty value is treated as missing, so the receiver falls back to `tickets.reviewed_sha` and never to `headSha`. A missing value makes the handoff `ignored` (`missing_review_head`). Phase C
requires the review commit to be the current PR head (`event.headSha`); a review
of an older head is `review_base_moved`, while a newer head with a new review
commit starts the next fix round.

`reviewBody` is the provider review text (GitHub `review.body`, Forgejo/Gitea
`review.content` or `review.body`). It is untrusted input: the handoff redacts it
with `redactText`, bounds it to `MAX_REVIEW_FEEDBACK`, and passes it only in the
fix request feedback/prompt alongside the review URL/number. It is never stored
on the delivery row or in the notification payload.

**Delivery-id fallback (A1):** if the provider header is absent, use
`sha256(rawBody)` as the delivery id and `received_at` as `event_at`. Identical
bodies dedupe; distinct replays of the same body are not distinguishable, which
is why delivery-id idempotency is the primary protection and D7 tracks the
residual replay risk.

## Event normalization

| Provider event | Normalized state | Ticket effect |
|---|---|---|
| GitHub `pull_request` `opened`/`reopened`/`ready_for_review`/`synchronize`, `draft=false` | `open` | `pr_state='open'` |
| Same actions with `pull_request.draft=true` (opened-as-draft or synchronize-as-draft) | `draft` | `pr_state='draft'` |
| GitHub `pull_request` `converted_to_draft` | `draft` | `pr_state='draft'` |
| GitHub `pull_request` `closed` with `merged=true` | `merged` | `pr_state='merged'` + notification |
| GitHub `pull_request` `closed` without merge | `closed` | `pr_state='closed'` + notification |
| GitHub `synchronize`/`ready_for_review`/`converted_to_draft` with `pull_request.state='closed'` (or `merged=true`) | ignored | never regress a terminal state (NFR2) |
| GitHub `pull_request_review` `submitted` with `changes_requested` | `review` | fix handoff + notification |
| GitHub `pull_request_review` `submitted` with `approved`/`commented` | `review` | audit only; `pr_state` unchanged |
| Forgejo/Gitea `pull_request` `opened`/`reopened`/`edited`/`synchronized` or `pull_request_sync` on an open PR, `draft=false` | `open` | `pr_state='open'` |
| Same events/edits with `pull_request.draft` (or `work_in_progress` on older Gitea/Forgejo servers before `draft`) true (including an `edited` draft toggle) | `draft` | `pr_state='draft'` |
| Forgejo/Gitea `edited`/`synchronized` with `pull_request.state='closed'` or `merged=true` | ignored | never regress a terminal state (NFR2) |
| Forgejo/Gitea `pull_request` `closed` (`merged` flag) | `merged`/`closed` | `pr_state` + notification |
| Forgejo/Gitea `issue_comment` with event type `pull_request_comment` (PR conversation comment) | ignored | recorded as `ignored` (`unsupported_event`); no ticket effect |
| Forgejo/Gitea `X-Forgejo-Event: pull_request_rejected` (event type `pull_request_review_rejected`) or `review.type` rejected | `review` | fix handoff + notification (phase C smoke, D9) |
| Forgejo/Gitea `X-Forgejo-Event: pull_request_approved` / `pull_request_comment` (event types `pull_request_review_approved`/`_comment`) or `review.type` approved/comment | `review` | audit only; `pr_state` unchanged |
| GitLab `Merge Request Hook` `open`/`update`/`reopen`, `draft` false (or `work_in_progress` false on older GitLab servers) | `open` | `pr_state='open'` |
| Same actions with `object_attributes.draft` (or `work_in_progress` on older GitLab servers) true | `draft` | `pr_state='draft'` |
| GitLab `Merge Request Hook` `merge` | `merged` | `pr_state='merged'` + notification |
| GitLab `Merge Request Hook` `update`/`open`/`reopen` with `object_attributes.state='closed'`/`'merged'` (a title/label edit after close) | ignored | never regress a terminal state (NFR2) |
| GitLab `Merge Request Hook` `close` | `closed` | `pr_state='closed'` + notification |
| GitLab `Merge Request Hook` `approved`/`unapproved` | `review` | audit; `unapproved` is a comment, not a fix request |

State precedence is `merged > closed > draft > open` for a single payload.
Unknown events/actions are `ignored`, never guessed. A signature-valid event
that normalizes to `null` is recorded as `ignored` with
`error_code='unsupported_event'` (FR8); only a missing/wrong signature or an
oversized body writes no row, and invalid JSON after verification records
`failed`. That row uses the provider event header (or `unknown`) as `event` and
the payload action when present. The `reviewDecision` is separate from `state`,
so a changes-requested review on an open PR keeps `pr_state` from being
overwritten by the review action.

## Repository and ticket binding

1. Resolve the exact `project_repos` row by `projectId` and the URL `provider`;
   a disabled row is rejected.
2. Normalize the payload repository:
   - GitHub/Forgejo/Gitea: `repository.full_name` or `repository.owner.login +
     '/' + repository.name`;
   - GitLab: `project.path_with_namespace` (nested groups preserved).
3. Compare it with the connected row's canonical identity
   (`owner/repo`, GitLab nested groups included). Mismatch → `ignored`.
4. Match the ticket in the same project, in order:
   - normalized `tickets.pr_url` equals the payload review URL (query/fragment
     removed, trailing slash removed);
   - otherwise `tickets.branch_name` equals the payload head branch, but only
     when exactly one non-deleted ticket matches; ambiguity → `ignored`.
5. Never use the `[Ticket #N]` title, the provider review number alone, or a
   global ticket id.

## State application and fix handoff

### `pr_state` path (FR5)

- A single `UPDATE tickets SET pr_state=$1, updated_at=NOW() WHERE id=$2 AND
  project_id=$3`; ticket status, phase, adoption, branch and `review_state` are
  untouched.
- Ordering: compare `event_at` with the last applied delivery for the same
  `repo_id`/`ticket_id`; ignore an older non-terminal event. A terminal
  `merged`/`closed` event applies only if its timestamp is not older than the
  last applied event. Missing timestamps use `received_at`.

### Changes-requested handoff (FR6)

This path intentionally uses the `fg-32` transition, which sets
`tickets.status='in_progress'`, `tickets.phase='in_progress'` and
`tickets.review_state='changes_requested'` inside `FixRequestService`. That is
the only status/phase change a webhook may cause.

1. Pre-check the locked ticket is currently `status='review'` and
   `phase='review'`; otherwise record `ignored` (`ticket_not_in_review`) and do
   not call the fix services.
2. `FixDispatchService.assertCanCreate(ticketId, 'human', { db: client })` —
   DB-only. `off` throws `ConflictError`; record `ignored` (`fix_loop_off`), not
   an error.
3. Resolve the branch/SHA inside the locked transaction (DB-only; no provider
   I/O):
   - `branch = event.headBranch || ticket.branch_name || ticket.fix_branch`
   - `reviewedSha = event.reviewedSha` when present. A review event must be on
     the current PR head: if `event.headSha` is present and differs from
     `event.reviewedSha`, record `ignored` (`review_base_moved`). Otherwise the
     event SHA is trusted, so a second changes-requested review on a new commit
     starts the next fix round.
   - If a different completed attempt is newer than the event
     (`eventAt < completed_at`), record `ignored` (`review_base_moved`); an
     attempt on the same SHA is the current review even when its
     `completed_at` is slightly after the provider event time.
   - `round` = the completed `ticket_review_attempts.round` that matches the
     event SHA when one exists, otherwise `ticket.review_round`.
   - If the provider omits the review SHA, fall back to the latest completed
     attempt or `ticket.reviewed_sha`, and to that attempt's round or
     `ticket.review_round`; an event older than the latest completed attempt is
     `review_base_moved`.
   - Validate the SHA (`40` or `64` hex) and the 255-char branch. If either is
     missing, record `ignored` (`missing_review_head`) and leave polling as the
     fallback; never call the provider.
   - The webhook passes `trustedBranchResolution: true` to
     `FixRequestService.createOrEnsureWithClient` so the supplied SHA/round are
     authoritative for a newer round; the locked branch is still checked. This
     is a trusted-caller option: only `GitWebhookService` sets it after the
     current-head/staleness checks, and user/HTTP callers must never supply it.
4. Call `FixRequestService.createOrEnsureWithClient(client, ticketId,
   { feedback }, { branchResolution, actorId: null, phaseMetadata })` inside the
   same transaction. The caller-owned path uses the supplied
   `branchResolution` and does not run `preResolve`/`preResolve`'s provider
   lookup. `feedback` starts with `<provider> review requested changes`, then
   the review URL/number, then the provider review body redacted with
   `redactText` and bounded (`MAX_REVIEW_FEEDBACK`); when the provider omits the
   body, the URL/number and an "open the review" instruction are still passed.
   A `branchResolution.reviewedSha` that disagrees with the latest
   attempt/ticket cache is `ignored` (`review_base_moved`), not retried with the
   PR head.
5. Classify `ConflictError`:
   - active request returned by `createOrEnsureWithClient` → idempotent
     `ignored`/`applied`, no error; a thrown active-request conflict is
     `ignored` (`fix_request_exists`);
   - `ticket_not_in_review`, `fix_loop_off`, stale branch/SHA/round, or a race
     that changes state → `ignored` with the matching `error_code`; return 200,
     do not retry the provider;
   - any other failure → row `failed`, 500 for retry.
6. Approval/comment/dismissal never call the fix services.
7. If a matched changes-requested event is `ignored` by the handoff
   (`fix_loop_off`, `missing_review_head`, `ticket_not_in_review`,
   `review_base_moved`, `fix_request_exists`), still notify once with the
   reason; the ticket state and fix requests are unchanged.

### Notifications (FR7)

- `NotificationService.createForGitEvent` inserts one `git_review` row per
  project-audience recipient (`recipientsForProject`: owner + `AGENT_READ`).
- Payload: `{ provider, reviewUrl, state, action, reason }`; `reason` is
  `null`/absent for an applied handoff and one of `fix_loop_off`,
  `missing_review_head`, `ticket_not_in_review`, `review_base_moved` or
  `fix_request_exists` for an ignored one. No reviewer identity, email, raw
  body or secret.
- For an applied `pr_state` update or fix handoff, the notification insert uses
  the same transaction/client as that change. A notification failure rolls the
  state/fix change back, marks the delivery `failed`, and returns 500; the
  provider retry sees the original ticket state and re-runs the whole event,
  including the notification. A changes-requested retry therefore cannot get
  stuck on the `ticket_not_in_review` pre-check after a committed handoff,
  because a committed handoff and its notification commit together.
- An `ignored` changes-requested handoff (`fix_loop_off`, `missing_review_head`,
  `ticket_not_in_review`, `review_base_moved`, `fix_request_exists`) has no state/fix write to share,
  so it uses its own transaction: insert the `git_review` notification with
  `action='ignored'` and that reason, update the delivery outcome, and commit.
  A notification failure marks the delivery `failed` and the retry re-runs the
  event (the ignored pre-check still matches).

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation/test | Operator action |
|---|---|---|---|---|
| Unknown/unsupported provider | URL provider is `local` or unknown | 401 `WEBHOOK_UNSUPPORTED` | Route test | None |
| Missing/undecryptable secret | Row has no secret or decrypt fails | 401, no row | Service test | Rotate the secret |
| Wrong signature/token | Bad/missing header | 401, no row | Provider/route tests | Re-check provider config |
| Oversized body | >1 MiB | 413 from raw-body middleware before parse | Route test | Fix provider payload/limit |
| Invalid JSON after a valid signature | Malformed body | 400, `failed` row, no ticket | Route test | Correct the sender; retry is safe |
| Repository mismatch | Payload names another repo | 200 `ignored` | Binding test | Check the connected URL |
| No/ambiguous ticket | URL and branch do not identify one ticket | 200 `ignored` | Matching tests | Link the PR or branch |
| Duplicate delivery | Same delivery id | 200, no second row/write | Idempotency test | None |
| Retry after transient failure | Row `failed`, provider retries | 5xx then 2xx | Retry test | Investigate `error_code` |
| Fix loop off / wrong state | `FixDispatchService` conflict or pre-check | 200 `ignored` | Handoff tests | Enable the mode or move the ticket |
| Database failure | Query/transaction error | 500, no partial write | Service test | Check DB; provider retries |
| Notification failure | Insert error | Transaction rolls back, row `failed`, 500 | Service test with a failed notification then a successful retry | Check notifications table |

## Security considerations

- Verify the signature over the raw bytes before parsing; the global JSON
  parser must not run first for this route.
- Use `crypto.timingSafeEqual` on equal-length buffers; compare lengths first.
- Cap the body at 1 MiB; reject over-limit before parse.
- The receiver is unauthenticated by design; signature + repository binding is
  the authorization boundary. It must not reveal whether a project or secret
  exists beyond 401.
- Never log headers, signatures, secrets, raw payloads or reviewer emails. Log
  delivery id, provider, event/action, outcome and project only.
- No redirects and no provider calls from the handler. The changes-requested
  handoff passes a precomputed `branchResolution`, so it cannot trigger
  `getReviewRequest`.
- The secret routes are owner/super-admin only (matching `fg-62`); a project
  admin with `PROJECT_MANAGE_MEMBERS` is refused. Connect remains allowed for a
  project admin, but connect does not expose the webhook secret.
- The delivery table is append/update only and stores no payload, so a DB leak
  does not expose repository content or credentials.
- Static-secret replay (GitHub/Gitea/GitLab) is residual risk; delivery-id
  idempotency and event-time ordering mitigate it but do not eliminate it (D7).
- Rate limiting beyond the body cap is D6; the receiver is cheap and DB-bounded,
  but a public endpoint still needs an operator-level proxy limit.

## Rollout and rollback

1. Migration 069 is additive; run it before deploying the receiver.
2. `GIT_WEBHOOKS_ENABLED` disables the receiver with 404 without a migration
   rollback. It defaults on only when `NODE_ENV` is not `production`
   (case-insensitive). Compose forwards `GIT_WEBHOOKS_ENABLED`,
   `GIT_WEBHOOK_BASE_URL` and `GIT_WEBHOOK_RECEIVED_STALE_SECONDS` to the API,
   so a development-mode deployment (including the production-style Compose file
   that defaults `NODE_ENV=development`) can set `GIT_WEBHOOKS_ENABLED=false` to
   disable it or `true` to opt in explicitly, and the public base URL and stale
   threshold are configurable per environment. `GIT_WEBHOOK_BASE_URL` is
   optional; when unset the URL is request-derived.
3. Owners rotate a secret and configure the provider webhook manually in phase
   1; the UI is D2.
4. Polling stays enabled as the fallback; the receiver does not disable it.
5. **Non-destructive rollback:** set the flag off, then run the 069 rollback.
   It drops `git_webhook_deliveries` and the two `project_repos` columns but
   **keeps** the extended `notifications.type` check and any existing
   `git_review` rows. Restoring the old check would fail validation on those
   rows; a destructive alternative is out of scope. The rollback test inserts a
   `git_review` row first.

## Test strategy

- Provider unit tests with recorded fixture payloads and computed signatures,
  including draft opens/synchronizes.
- Service tests with mocked `pg`/`utils/crypto` cover idempotency, binding,
  ordering, state mapping, the no-provider-call handoff, conflict
  classification and notifications.
- Route tests with `supertest` cover 400/401/413/200, raw-body capture and two
  connected providers.
- Migration tests assert the table/columns, the notification check and the
  non-destructive rollback with a pre-existing `git_review` row.
- Frontend is out of scope for phase 1.

## Review focus

1. Signature verification before parse and constant-time comparison.
2. No path from an unverified request to a ticket or notification write.
3. Repository/provider binding prevents cross-project/cross-provider
   application and route ambiguity.
4. `fg-32` ownership: no direct `review_state` write; only the policy-gated
   handoff changes status/phase/review_state.
5. `fg-36` ownership: the `pr_state` path changes no status/phase.
6. Migration rollback is non-destructive with existing `git_review` rows.
7. Idempotency/retry, event-time ordering and the delivery-id fallback.
8. Draft detection for all three providers.
9. The handoff passes `branchResolution` and makes no provider call.
