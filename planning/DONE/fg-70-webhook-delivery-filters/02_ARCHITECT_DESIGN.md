# 02 — Design (fg-70)

## Current state (the only infrastructure audit)

- `GitWebhookService.listDeliveries` (`fg-65`) resolves the active repo for a
  provider, then selects audit columns with `project_id = $1 AND repo_id = $2`
  and an optional `id < $n::bigint` cursor, ordered `id DESC`, reading
  `limit + 1` rows.
- The route validates `limit` (1–100, default 20) and `before` (bounded
  `idPathParam`) with Joi, then calls the controller. The controller enforces
  the owner/super-admin gate before the service call.
- The card lists the newest page and pages with `before`; the hand-written
  client normalizes the page. A failed read replaces the body; a failed
  paging request keeps the rows (post-#351).

## Design summary

Add three optional, independently validated filters and AND them into the
existing `WHERE` as bind parameters. The frontend keeps filter state, resets
the cursor on a filter change and passes the filters to both the first page and
“Load more”. A failed initial read gets a Retry button.

## Alternatives considered

1. **Client-side filtering of the loaded page** — cheap, but it cannot find
   rows beyond the loaded page and breaks with the audit's unbounded history.
   Rejected.
2. **A dedicated filtered endpoint** — duplicates the gate, validator and page
   shape. Rejected; the existing endpoint is additive.
3. **`outcome` as a free string** — permits typos and returns silent empty
   pages. Rejected; the DB constraint enumerates it.
4. **`event` as an enum** — would reject raw header events stored by
   `_ingest`. Rejected; a trimmed, length-bounded string is correct.

## Data model & migrations

No migration. `git_webhook_deliveries` already stores `outcome`, `event` and
`ticket_id` (migration 069). The existing `(project_id, repo_id, id)` access
path is unchanged; filtered indexes stay conditional (`00` D2).

## API contract

`GET /git/{projectId}/repo/{provider}/webhook/deliveries`

| Query | Type | Rules |
|---|---|---|
| `limit` | integer | 1–100, default 20 (unchanged) |
| `before` | string | bounded positive delivery id (unchanged) |
| `outcome` | string | one of `received`, `applied`, `ignored`, `failed` |
| `event` | string | trimmed, max 128 chars |
| `ticketId` | string | bounded positive id (`idPathParam`) |

Response is unchanged: `{ provider, deliveries[], hasMore }` (audit fields
only). All filters are optional and combine with AND.

## Data flow

1. Route Joi validation rejects an invalid filter (400) before the controller.
2. Controller checks owner access (403) and forwards the filters.
3. Service builds `project_id/repo_id` plus one predicate per supplied filter,
   all as bind parameters; the cursor and `limit + 1` are appended in order.
4. The card maps its filter controls to the client options; any filter change
   clears the cursor and reloads the first page; “Load more” reuses the filters.

## Failure modes and recovery

| Failure | Behavior | Recovery |
|---|---|---|
| Unknown `outcome` / bad `ticketId` / long `event` | 400 `VALIDATION_ERROR`, no delivery query | Fix the filter |
| Filter matches nothing | 200 with `deliveries: []`, `hasMore: false` | Clear/change the filter |
| Filter plus cursor | Cursor applies within the filtered set | Continue paging |
| DB error | Existing 500 handler | Retry |
| Initial read fails | Card shows the error and a Retry action | Retry re-runs the read |
| Paging fails | Rows stay, inline error, Retry (#351) | Retry |

## Security considerations

- The owner/super-admin gate is unchanged and runs before the service.
- Every filter is a bind parameter; no SQL text interpolation (NFR2).
- `event` is length-bounded; `outcome` is enumerated; `ticketId` is bounded.
- The SELECT list is unchanged, so no payload/hash/secret leaks (NFR1).
- Filters cannot widen scope: `project_id`/`repo_id` are always present.

## Performance

- One indexed scoping predicate plus optional non-indexed predicates on a
  bounded page (≤100). Volume is expected to stay small (`fg-65` A3).
- No extra queries; the repo lookup is unchanged.
- No polling (NFR4).

## Risks & edge cases

- A filter combination is valid but empty — the UI must say so rather than
  “No deliveries yet”.
- Clearing a filter must reset paging, or the cursor would point into the old
  result set.
- `ticketId` must accept the numeric string form the API already uses.

## Review focus

Filter SQL parameterization, validation ordering (400 before any delivery
query), paging with filters, and the initial-retry UX.

## Rollout

Additive; no flag. Older clients omit the filters and keep today's behavior.

## Open questions

None.
