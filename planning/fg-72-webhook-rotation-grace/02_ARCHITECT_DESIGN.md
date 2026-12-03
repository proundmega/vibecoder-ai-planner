# 02 — Design (fg-72)

> Requirements live in `01`; status, evidence and deferred scope live in `00`.
> This document owns the current-state audit, data model, rotation/verification
> design, failure modes, security and rollout.

## Current state

- `project_repos` stores one `webhook_secret_encrypted` and
  `webhook_secret_created_at` per active row (fg-63 A2).
- `GitProjectService.rotateWebhookSecret` replaces the encrypted secret and
  timestamp in one `UPDATE`; the plaintext is returned once.
- `GitWebhookService._ingest` resolves the active row, decrypts the secret and
  calls `provider.verifyWebhook(headers, rawBody, secret)` before any delivery
  row is inserted.
- Provider verification is timing-safe: GitHub HMAC-SHA256, Forgejo HMAC,
  GitLab shared-secret comparison.
- The receiver treats a failed signature as 401 and writes no delivery row
  (fg-63 NFR2/NFR3).

## Data model (migration 075)

```sql
ALTER TABLE project_repos
  ADD COLUMN IF NOT EXISTS webhook_previous_secret_encrypted TEXT,
  ADD COLUMN IF NOT EXISTS webhook_previous_secret_expires_at TIMESTAMPTZ;
```

Rollback drops both columns. Both are nullable; existing rows have no previous
secret, which means no grace until the next rotation. No backfill.

## Rotation

`GitProjectService.rotateWebhookSecret` runs one statement:

```sql
UPDATE project_repos
   SET webhook_previous_secret_encrypted = CASE
         WHEN $4::int > 0 AND webhook_secret_encrypted IS NOT NULL
           THEN webhook_secret_encrypted
         ELSE NULL
       END,
       webhook_previous_secret_expires_at = CASE
         WHEN $4::int > 0 AND webhook_secret_encrypted IS NOT NULL
           THEN $5::timestamptz
         ELSE NULL
       END,
       webhook_secret_encrypted = $3,
       webhook_secret_created_at = NOW(),
       updated_at = NOW()
 WHERE project_id = $1 AND provider = $2 AND is_active = TRUE
 RETURNING provider, webhook_secret_created_at;
```

- `$3` is the new encrypted secret; `$4` is
  `GIT_WEBHOOK_SECRET_GRACE_SECONDS` (default 86400, `0` disables, clamped
  to 30 days); `$5` is the API-computed expiry (`now + grace`).
- PostgreSQL evaluates all `SET` expressions against the old row, so the
  previous column receives the pre-rotation secret.
- A second rotation before expiry overwrites the previous column with the
  current secret and resets the expiry; only one generation is kept.
- The response remains `{provider, secret, webhookUrl, createdAt}`; no previous
  secret or expiry is returned.

## Verification fallback

`GitWebhookService._ingest` selects the previous columns with the repository,
then:

1. decrypt and verify with the current secret;
2. only if that fails, and `webhook_previous_secret_encrypted` exists and
   `webhook_previous_secret_expires_at > NOW`, decrypt and verify with the
   previous secret;
3. if neither verifies, throw the existing `WEBHOOK_UNAUTHORIZED` (401) before
   inserting a delivery row.

The current secret is authoritative and always tried first. The previous
secret is never used when the current secret verifies, when the expiry is
missing/past, or when decryption fails. Expired previous secrets are ignored
and overwritten on the next rotation; no cleanup job is needed.

## Failure modes and recovery

| Failure | Behaviour |
|---|---|
| Current secret fails, previous valid and unexpired | Accept the delivery; audit/idempotency behave normally |
| Current secret fails, previous expired/missing | 401 `WEBHOOK_UNAUTHORIZED`, no delivery row |
| Previous secret cannot be decrypted | 401, no delivery row; the current path is unaffected |
| Both secrets fail | 401, no delivery row |
| Grace `0` | Rotation stores no previous secret; the old key is rejected immediately |
| Second rotation before expiry | The previous column is replaced by the current secret; the earliest key is no longer accepted |
| Migration 075 not applied | The receiver's `SELECT` fails until migrations run; deploy migrations before the new code |
| Rotate SQL failure | The transaction/statement fails; the current secret is unchanged |
| Clock skew | The API computes `$5` and compares it with `Date.now()`; the database clock does not shift the window |

## Security considerations

- The previous secret uses the same AES encryption path (`encrypt`/`decrypt`)
  as the current secret; no plaintext is stored.
- The previous secret is never returned by rotate/read, logged, notified or
  written to a delivery row. Logs name the provider/event/outcome only.
- Provider helpers perform timing-safe comparisons; the fallback does not add a
  non-constant-time comparison.
- A failed old-secret attempt still returns the same 401/no-row response, so it
  cannot be distinguished from a bad current signature by the caller.
- The grace window is bounded by the environment setting (clamped to 30
days) and `0` is the immediate invalidation path.
- The columns are owner/super-admin-only data via the existing rotate/read
  gate; the receiver uses the service role.

## Rollout and rollback

- Apply migration 075 before deploying the code; it is additive.
- Default grace is 24h. Set `GIT_WEBHOOK_SECRET_GRACE_SECONDS=0` to disable the
  grace immediately (existing previous columns are then ignored).
- Roll back the service first; the columns are inert. Migration rollback drops
  the two columns and loses only the in-flight grace.
- The API response, frontend card and delivery audit are unchanged.

## Review focus

- The rotation `SET` uses the old row value for the previous column.
- The fallback is strictly after a current-secret failure and only inside the
  expiry.
- A rejection writes no delivery row and keeps the 401 code.
- `0` clears the previous secret and env validation rejects negatives.
- Migration 075 is registered after 074 with a rollback.
- No API/frontend/contract change.
