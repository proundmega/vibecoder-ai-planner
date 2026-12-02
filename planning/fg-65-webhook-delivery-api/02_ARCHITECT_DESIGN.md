# 02 — Design (fg-65)

> Requirements live in `01`. Status, evidence and deferred scope live in
> `00`. This document owns the current-state audit, the endpoint design, data
> access, failure modes and security considerations.

## Current state

- `git_webhook_deliveries` (migration 069) stores `id`, `repo_id`,
  `project_id`, `provider`, `delivery_id`, `event`, `action`, `outcome`
  (`received|applied|ignored|failed`), `ticket_id`, `review_number`,
  `event_at`, `payload_sha256`, `error_code`, `received_at`, `processed_at`,
  unique on `(repo_id, delivery_id)`.
- Indexes: `(project_id, received_at DESC)` and `(ticket_id, event_at DESC)`.
- `GitWebhookService` inserts and updates rows (`_insertDelivery`,
  `_finishOn`) but exposes no read.
- Owner routes resolve the newest active `project_repos` row for a provider
  (`GitProjectService.getWebhookInfo` / `rotateWebhookSecret`) and gate on
  `requireProjectAccess` (owner or super admin).
- `GET /git/providers` reports `supportsWebhooks`; `local` is false.

## Endpoint

```
GET /api/v1/git/:projectId/repo/:provider/webhook/deliveries?limit=20&before=<id>
```

Auth: user JWT (`verifyToken`), then `requireProjectAccess` in the controller
("Only the project owner or a super admin can read webhook deliveries").

Query validation (Joi, `validators/git.js`):

- `limit`: integer 1..100, default 20.
- `before`: canonical positive bigint string (`^[1-9]\d{0,18}$`), optional.

Response `data`:

```json
{
  "provider": "forgejo",
  "deliveries": [
    {
      "id": "412",
      "deliveryId": "uuid-from-provider",
      "event": "pull_request_review",
      "action": "submitted",
      "outcome": "applied",
      "ticketId": "42",
      "reviewNumber": 7,
      "errorCode": null,
      "eventAt": "2026-12-02T10:00:00.000Z",
      "receivedAt": "2026-12-02T10:00:01.120Z",
      "processedAt": "2026-12-02T10:00:01.240Z"
    }
  ],
  "hasMore": true
}
```

Errors: 400 invalid provider/limit/before/unsupported webhooks, 403 non-owner,
404 no active repository, 500 unexpected database failure.

The route/controller and the regenerated spec/client land in slice B; the
200 response schema and the contract row land in slice C (`00` D5). Slice A
implements the read and its cursor validation.

## Resolution and query

1. Normalize the provider and reject one without `supportsWebhooks`
   (`ValidationError` → 400), matching `GitProjectService._webhookProvider`.
2. Select the newest active repository:
   `SELECT id FROM project_repos WHERE project_id=$1 AND provider=$2 AND is_active=TRUE ORDER BY created_at DESC LIMIT 1`.
   Missing → `NotFoundError` (404).
3. Read `limit + 1` rows:

```sql
SELECT id, delivery_id, event, action, outcome, ticket_id, review_number,
       error_code, event_at, received_at, processed_at
  FROM git_webhook_deliveries
 WHERE project_id = $1 AND repo_id = $2
   AND ($3::bigint IS NULL OR id < $3::bigint)
 ORDER BY id DESC
 LIMIT $4
```

4. Drop the extra row, set `hasMore = rows.length > limit`, and map ids to
   strings (`BIGSERIAL`/`BIGINT` arrive as strings, mapping keeps them stable).

`payload_sha256` is never selected. `project_id` and `repo_id` are both
filters, so a sibling repository of the same provider is out of scope even if
its deliveries exist.

## Pagination semantics

- `before` is exclusive; the next page passes the last `deliveries[].id`.
- `hasMore` is computed from the `limit + 1` probe, not from a count.
- A deleted row between pages only shrinks the next page; it cannot repeat a
  row because the cursor is strictly less-than.

## Failure modes

| Failure | Behavior |
|---|---|
| Unknown provider path | Joi 400 before the controller |
| Provider without webhooks (`local`) | `ValidationError` 400, no query |
| No active repository row | `NotFoundError` 404 |
| Non-owner member/project admin | `requireProjectAccess` 403 before the delivery query |
| Invalid `limit`/`before` | Joi 400 |
| Database error | 500 via the standard error handler; no partial data |
| Very large table | Bounded read (`limit + 1`) ordered by the primary key backward scan; D3 adds a composite index if volume warrants |
| Delivery removed between pages | Next page shrinks; no duplicates |

## Security considerations

- The route is owner/super-admin only and reuses the project gate; it adds no
  permission and no agent path.
- The select excludes `payload_sha256`; there is no body, signature, secret or
  reviewer identity in the table or the response.
- `delivery_id`, `event`, `action` and `error_code` are provider-influenced
  strings; they are returned as JSON values and must be rendered as text by
  the client (slice 2 uses Vue text interpolation, never `v-html`).
- `before` is validated as a canonical positive bigint bounded to
  `9223372036854775807` (the `BIGSERIAL` maximum); a larger value is 400
  before the query, so it cannot inject or overflow the parameter.
- The response is scoped by both `project_id` and the resolved `repo_id`;
  cross-project reads are impossible without passing the owner gate for that
  project.

## Rollout

Additive route and read-only service method; no migration, no receiver change.
Slice 2 (UI) depends only on this contract; if the API is reverted the card
disappears with it.
