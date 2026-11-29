# 02 — Design (fg-63)

> Requirements are numbered in `01_ARCHITECT_REQUIREMENT.md`; status, decisions
> and deferred scope live in `00_ARCHITECT_CHECKLIST.md`. This document owns the
> current-state audit, the design, the data model and the failure/security
> analysis. It does not repeat the requirement text.

## Current-state audit

| Area | Current behaviour | Evidence |
|---|---|---|
| Repository rows | One row per `(project_id, provider)` with encrypted token/SSH key; no webhook secret | `backend/src/migrations/007_project_repos.sql`, `063_git_provider.sql` |
| Review URLs | `tickets.pr_url` stores the provider review URL; `pr_state` defaults to `open` | `008_ticket_repo_fields.sql`, `GitProjectService.createReviewRequest` |
| Review reads | UI/agent polls `GitProjectService.getReviewRequest`/`listReviewRequests`; Forgejo/Gitea has no `getReviewRequest` | `backend/src/providers/git/forgejo.js:475`, `gitlab.js:423`, `github.js:75` |
| Review/fix cache | `tickets.review_state`, `review_round`, `reviewed_sha` are written by `fg-32` services | `064_ticket_fix_requests.sql`, `FixRequestService`, `FixCompletionService` |
| Fix dispatch | `FixDispatchService.assertCanCreate(ticketId, 'human')` enforces `fix_loop_mode`; `FixRequestService.createOrEnsure` creates one active request | `backend/src/services/FixDispatchService.js`, `FixRequestService.js` |
| Body parsing | Global `express.json()` before the routers | `backend/src/index.js:48` |
| Owner check | `gitController.requireProjectAccess` gates Git reads/connect on owner or super admin | `backend/src/controllers/gitController.js:34` |
| Notifications | Fixed type list `question/run_succeeded/run_failed/budget_exceeded`; owner + `AGENT_READ` recipients | `backend/src/services/NotificationService.js`, `060_ticket_questions_notifications.sql` |

The gap is the inbound path: nothing verifies a provider signature, nothing
records a delivery, and nothing turns a human verdict into a fix request.

## Design summary

```
GitHub / Forgejo / GitLab
        │  POST /api/v1/git/webhooks/:projectId
        ▼
raw-body middleware (1 MiB, before express.json)
        ▼
GitWebhookService.receive(projectId, headers, rawBody)
  1 resolve repo row + decrypt secret
  2 provider.verifyWebhook(headers, rawBody, secret)
  3 JSON.parse only after verification
  4 provider.normalizeWebhookEvent(headers, payload)
  5 insert delivery (idempotent, repository-bound)
  6 match ticket by pr_url/branch (project-scoped)
  7 apply pr_state + optional fix handoff + notification
  8 update delivery outcome
        ▼
JSON response (200 applied/ignored/duplicate, 401/400/413/500)
```

The handler is database-only (no provider I/O, no queue) and is safe to expose
without a JWT because every mutation requires a valid signature.

## Data model

### `project_repos` additions (migration 068)

```sql
ALTER TABLE project_repos
  ADD COLUMN IF NOT EXISTS webhook_secret_encrypted TEXT,
  ADD COLUMN IF NOT EXISTS webhook_secret_created_at TIMESTAMPTZ;
```

The secret is generated with `crypto.randomBytes(32).toString('hex')` and stored
with `utils/crypto.encrypt`. It is nullable so existing rows keep working; a
webhook request for a row without a secret fails closed (401).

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
`payload_sha256` is a diagnostic correlation hash only.

### Notifications

Migration 068 extends the `notifications.type` check with `git_review`; the
service gains `createForGitEvent`. Payload carries
`{ provider, reviewUrl, state, action }` only.

## Secret lifecycle

- `POST /git/:projectId/repo/webhook/secret` (verifyToken, owner/super-admin):
  generate, encrypt, `UPDATE ... RETURNING`, return
  `{ secret, webhookUrl, provider }` once. The response is never cached.
- `GET /git/:projectId/repo/webhook` (same gate): return
  `{ configured, webhookUrl, provider, createdAt }`, never the secret.
- Both routes use the existing `requireProjectAccess`/`gitController` pattern.
- `webhookUrl` is `GIT_WEBHOOK_BASE_URL` + `/api/v1/git/webhooks/:projectId`
  when the env is set, otherwise derived from the request (`req.protocol`,
  `req.get('host')`) with the existing trust-proxy policy.
- Rotation replaces the ciphertext in one statement; in-flight deliveries
  signed with the old secret fail (D5 covers a grace window).

## Provider verification contract

A provider implements two optional methods on the existing instance:

```js
verifyWebhook(headers, rawBody, secret) -> boolean
normalizeWebhookEvent(headers, payload) -> {
  deliveryId, event, action, eventAt,
  repository, number, url, headBranch, headSha, baseBranch,
  state,                 // open|draft|closed|merged|review
  reviewDecision         // approved|changes_requested|commented|null
} | null
```

| Provider | Signature | Delivery id | Event header |
|---|---|---|---|
| GitHub | `X-Hub-Signature-256: sha256=<hex>` HMAC-SHA256 over the raw body | `X-GitHub-Delivery` | `X-GitHub-Event` |
| Forgejo/Gitea | `X-Forgejo-Signature` or `X-Gitea-Signature`, hex HMAC-SHA256 | `X-Forgejo-Delivery` / `X-Gitea-Delivery` | `X-Forgejo-Event` / `X-Gitea-Event` |
| GitLab | `X-Gitlab-Token` constant-time equality (no HMAC) | `X-Gitlab-Event-UUID` | `X-Gitlab-Event` |

If a provider does not implement the methods, the receiver returns 401
(`WEBHOOK_UNSUPPORTED`) rather than trusting the payload. `local` provider
rejects webhooks entirely.

## Event normalization

| Provider event | Normalized state | Ticket effect |
|---|---|---|
| GitHub `pull_request` `opened`/`reopened`/`ready_for_review`/`synchronize` | `open` | `pr_state='open'` |
| GitHub `pull_request` `converted_to_draft` | `draft` | `pr_state='draft'` |
| GitHub `pull_request` `closed` with `merged=true` | `merged` | `pr_state='merged'` + notification |
| GitHub `pull_request` `closed` without merge | `closed` | `pr_state='closed'` + notification |
| GitHub `pull_request_review` `submitted` with `changes_requested` | `review` | fix handoff + notification |
| GitHub `pull_request_review` `submitted` with `approved`/`commented` | `review` | audit + `pr_state` unchanged |
| Forgejo/Gitea `pull_request` `opened`/`reopened`/`synchronized` | `open` | `pr_state='open'` |
| Forgejo/Gitea `pull_request` `closed` (`merged` flag) | `merged`/`closed` | `pr_state` + notification |
| Forgejo/Gitea `pull_request_review` (when emitted) | `review` | same verdict mapping |
| GitLab `Merge Request Hook` `open`/`update`/`reopen` | `open` | `pr_state='open'` |
| GitLab `Merge Request Hook` `merge` | `merged` | `pr_state='merged'` + notification |
| GitLab `Merge Request Hook` `close` | `closed` | `pr_state='closed'` + notification |
| GitLab `Merge Request Hook` `approved`/`unapproved` | `review` | audit; `unapproved` treated as a comment, not a fix request |

Unknown events/actions are recorded `ignored`, never guessed.

## Repository and ticket binding

1. Resolve the `project_repos` row by `projectId` and the provider from the
   route/secret; a disabled row is rejected.
2. Normalize the payload repository:
   - GitHub/Forgejo/Gitea: `repository.full_name` or `repository.owner.login +
     '/' + repository.name`;
   - GitLab: `project.path_with_namespace`.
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

- `pr_state` writes are a single `UPDATE tickets SET pr_state=$1, updated_at=NOW()
  WHERE id=$2 AND project_id=$3`; ticket status, phase, adoption, branch and
  `review_state` are untouched.
- Ordering: compare `event_at` with the last applied delivery for the same
  `repo_id`/`ticket_id`; ignore an older non-terminal event. A terminal
  `merged`/`closed` event applies only if its timestamp is not older than the
  last applied event. Missing timestamps use `received_at`.
- Changes requested:
  1. `FixDispatchService.assertCanCreate(ticketId, 'human')` — `off` throws
     `ConflictError`, which the receiver records as `ignored` (not an error).
  2. `FixRequestService.createOrEnsure(ticketId, { feedback })` with a short
     redacted feedback string (`<provider> review requested changes`) — exactly
     one active request.
  3. A `409`/`ConflictError` from an existing request is idempotent, not a
     failure.
- Approval/comment/dismissal never call the fix services.
- The receiver does not write `review_state`; the fix service does.

## Failure modes

| Failure | Behaviour |
|---|---|
| Unknown provider / local repo | 401, no delivery row |
| Missing or undecryptable secret | 401, no delivery row |
| Wrong signature / token | 401, no delivery row |
| Oversized body | 413 from the raw-body middleware, no row |
| Invalid JSON after a valid signature | 400, delivery row `failed`, provider may retry |
| Repository identity mismatch | 200, row `ignored` |
| No ticket match / ambiguous branch | 200, row `ignored` |
| Duplicate delivery id | 200, no second write and no new row; original outcome returned |
| Prior delivery `failed` | allow reprocess; update the same row |
| Notification/fix service error | row `failed`, 500 so the provider retries; `pr_state` write is in the same transaction as the row outcome where possible |
| DB unavailable | 500, no partial state (transaction) |

## Security considerations

- Verify the signature over the raw bytes before parsing; never trust
  `req.body` produced by the global JSON parser for this route.
- Use `crypto.timingSafeEqual` on equal-length buffers; compare lengths first.
- Cap the body at 1 MiB and reject missing content type? Accept `*/*` because
  providers differ, but verify before parse.
- The receiver is unauthenticated by design; the signature plus repository
  binding is the authorization boundary. It must not reveal whether a project
  or secret exists beyond 401.
- Never log headers, signatures, secrets, raw payloads or reviewer emails.
  Log delivery id, provider, event/action, outcome and project only.
- Do not follow redirects or call the provider from the handler.
- The secret endpoint is owner/super-admin only, matching `fg-62`; a project
  admin with `PROJECT_MANAGE_MEMBERS` is refused.
- The delivery table is append/update only; no payload means a DB leak does not
  expose repository content or credentials.
- Static-secret replay (GitHub/Gitea/GitLab) is residual risk; delivery-id
  idempotency and event-time ordering mitigate it but do not eliminate it (D7).

## Rollout

1. Migration 068 is additive; run it before deploying the receiver.
2. `GIT_WEBHOOKS_ENABLED=false` (default true in development, explicit in
   production) disables the receiver with 404 without a migration rollback.
3. Owners rotate a secret and configure the provider webhook manually in phase
   1; the UI is D2.
4. Polling stays enabled as the fallback; the receiver does not disable it.
5. Rollback: set the flag off, then run the 068 rollback (drops the table and
   columns; notifications keep the `git_review` rows but the check must be
   restored by the rollback).

## Test strategy

- Provider unit tests with recorded fixture payloads and computed signatures.
- Service tests with mocked `pg`/`utils/crypto` cover idempotency, binding,
  ordering, state mapping and fix handoff.
- Route tests with `supertest` cover 401/400/413/200 and the raw-body path.
- Migration test asserts the table/columns and rollback.
- Frontend is out of scope for phase 1.

## Review focus

1. Signature verification before parse and constant-time comparison.
2. No path from an unverified request to a ticket or notification write.
3. Repository binding prevents cross-project application.
4. `fg-32` ownership: no direct `review_state` write; `fix_loop_mode` respected.
5. `fg-36` ownership: no ticket status/phase change.
6. Migration rollback and secret rotation semantics.
7. Idempotency/retry and event-time ordering.
