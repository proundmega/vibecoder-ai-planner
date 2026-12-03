# 01 — Requirement (fg-70)

> Requirements are numbered `FR*`/`NFR*`. Tests are named with their ID.

## Problem

The delivery audit (`fg-65`) returns the newest rows only. When an owner is
debugging one review, one ticket or the `ignored`/`failed` rows, they page
through every delivery. The settings card also leaves a failed initial read
without a retry action (a #351 review note).

## Goals

- Optional `outcome`, `event` and `ticketId` filters on the existing owner
  delivery listing, combined with the current repo scoping and cursor.
- The settings card exposes the three filters and keeps them across paging.
- A failed initial webhook read is retryable from the card.

## Non-goals

- A live tail of new deliveries (deferred, `00` D1).
- Filtering by date range, reviewer or provider error class beyond `outcome`.
- Saved presets or URL-carried filters.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Per-project delivery volume stays small enough for the existing access path. | A filtered sort would need a new index (`00` D2). | `fg-65` NFR3 bounds the page; no new index unless measured. |
| A2 | Provider events are open strings (normalized names plus raw headers such as `push`), not a closed enum. | An enum on `event` would reject legitimate rows. | `GitWebhookService._ingest` stores `normalized?.event || rawEvent`. |
| A3 | Ticket ids are `BIGSERIAL`; the bounded numeric check used for `before` also fits `ticketId`. | A larger id would 500 on cast. | Reuse `idPathParam` with the `9223372036854775807` bound. |
| A4 | Filters are additive; existing clients that omit them are unchanged. | A breaking contract change would need a version bump. | All filters optional; page shape unchanged. |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The owner listing accepts optional `outcome`, `event` and `ticketId` and ANDs them with the active-project/repo scope and the `before`/`limit` cursor. | A request with filters returns only matching rows, newest-first, with a correct `hasMore`; combining filters narrows further. |
| FR2 | Invalid filters are rejected without querying deliveries: unknown `outcome`, non-numeric/out-of-range `ticketId`, `event` longer than 128 chars. The 403/404 behavior is unchanged. | Route tests return 400 with no service call; owner gate still returns 403. |
| FR3 | The settings card offers outcome/event/ticket filters, resets to the first page on a filter change, keeps the filters on “Load more”, and shows a filter-aware empty state. | Card tests assert the request parameters, the appended page and the empty state. |
| FR4 | A failed initial settings read renders a Retry action that re-runs the read; a rotate failure keeps the existing URL/actions. | Card tests: read failure → Retry → success; rotate failure unchanged. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Audit-only: the SELECT list is unchanged; no payload hash, body, secret or reviewer data. | Service test asserts the selected columns/params. |
| NFR2 | Filters are parameterized and cannot alter `ORDER BY`, `LIMIT` or inject SQL. | Service tests assert values become bind parameters, not SQL text. |
| NFR3 | The page contract is unchanged (`provider`, `deliveries`, `hasMore`); the change is additive query only. | Contract tests continue to pass. |
| NFR4 | No polling or background request is introduced; one request per user action. | No `setInterval` in the card. |

## In scope

Backend service/validator/controller/route, unit/integration tests, spec and
generated client, frontend client and card, tests, planning docs.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Slice A | `listDeliveries` filter parameters; Joi query schema; controller pass-through; route JSDoc | `backend/src/services/GitWebhookService.js`, `validators/git.js`, `controllers/gitController.js`, `api/git.js` |
| Slice B | Real-DB filter coverage; regenerated spec/client | `backend/src/__tests__/integration/gitWebhookReceiver.integration.test.js`, `openapi-generated.json`, `frontend/src/api/generated` |
| Slice C | Card filter controls, paging reset, initial Retry; hand-written client options | `frontend/src/api/git.ts`, `WebhookSettingsCard.vue`, tests |
| DB | Read-only; no migration; no new index | migration 069 table |
| Auth/permissions | Reuses the owner/super-admin gate; no new permission | `gitController.requireProjectAccess` |
| Rollback | Revert the filter parameters/controls; the endpoint stays compatible | git revert |

## Out of scope

Live tail (`00` D1), new indexes (`00` D2), saved presets (`00` D3).

## Open questions

None. The filter interaction is apply-on-change (`00` decision 1).

## Dependencies

`fg-63` (delivery table/receiver), `fg-65` (listing endpoint and card).
