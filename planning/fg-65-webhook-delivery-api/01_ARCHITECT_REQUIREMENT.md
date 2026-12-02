# 01 — Requirements (fg-65)

> Status, evidence, readiness, deferred scope and decisions live in
> `00_ARCHITECT_CHECKLIST.md`. This document owns the numbered requirements,
> acceptance criteria, assumptions and change impact.

## Problem

`fg-63` writes one `git_webhook_deliveries` row per accepted provider delivery
and exposes rotation/read of the webhook secret. It exposes no way to read the
delivery history, so an owner cannot answer "did the provider call us, and why
did nothing happen?" without database access. The receiver already records the
needed evidence (`outcome`, `event`, `action`, `ticket_id`, `review_number`,
`error_code`, timestamps), but never the raw body.

## Goals

1. An owner/super-admin can page the recent deliveries for the active
   repository of one provider, newest first.
2. The page is bounded and keyset-paginated so it is safe on a growing table.
3. The response exposes only audit fields: no body, hash, signature, secret or
   reviewer identity.
4. A second slice renders the same data in the Git settings webhook card.

## Non-goals

- Retention/pruning and metrics (`fg-63` D8, `00` D1).
- Filtering by arbitrary fields, search or a live tail (`00` D2).
- Changing the receiver, its writes or the delivery table.
- Exposing the payload hash or any provider request content.

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The owner/super-admin lists the recent deliveries of the project's active repository for one provider, newest first. | `GET /api/v1/git/:projectId/repo/:provider/webhook/deliveries` returns `{ provider, deliveries, hasMore }`; each row carries `id`, `deliveryId`, `event`, `action`, `outcome`, `ticketId`, `reviewNumber`, `errorCode`, `eventAt`, `receivedAt`, `processedAt`; ids are strings and nullable fields are `null`. |
| FR2 | The listing is bounded and keyset-paginated. | `limit` defaults to 20 and is capped at 100; `before` is an exclusive delivery id cursor; `hasMore` is true only when another page exists; an invalid `limit` or `before` is 400. |
| FR3 | The endpoint is scoped and fails closed. | A provider without webhook support is 400, no active repository is 404, and a non-owner member/project admin is 403 before any delivery query; a non-owner super admin is allowed. |
| FR4 | The Git settings page shows the deliveries and pages them. | The webhook card lists the newest deliveries with outcome, event, ticket/review and error reason, loads more with the cursor, and renders the empty and error states. |
| NFR1 | The response never leaks execution data. | No `payload_sha256`, request body, signature, secret or reviewer email is returned; the only identities are numeric ticket/review ids. |
| NFR2 | The query cannot be used to exfiltrate another project. | `project_id` and the resolved `repo_id` both filter the query; a delivery from another project or a sibling repository of the same provider is never returned. |
| NFR3 | The page is bounded work. | At most `limit + 1` rows are read, the query orders by the primary key and the existing repository/project indexes bound the scanned set. |

## Acceptance criteria

1. An owner sees deliveries for the active provider repository newest first,
   with the documented fields and string ids; a second provider is not mixed in.
2. `limit` defaults to 20, a value above 100 is rejected (400), `before`
   returns the next page, and `hasMore` is false on the last page.
3. A member or non-owner project admin gets 403 and no delivery query runs; a non-owner
   super admin succeeds; an unknown provider is 400 and a provider without an
   active repository is 404.
4. No response field contains the payload hash, body, secret or reviewer data.
5. The Git settings card renders the same fields, pages with `before`, and
   shows the empty and error states (`FR4`, slice 2).
6. `node planning/check-planning.js`, backend unit and integration suites pass.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Active-repository resolution matches the read/rotate endpoints (latest active row per provider). | Listings could mix repositories or show an empty page for a connected repo. | `GitProjectService.getWebhookInfo`/`rotateWebhookSecret`; `fg-63` A2. |
| A2 | `id` increases with receipt time, so a descending-id cursor is a stable newest-first page. | A row inserted with a lower id would be skipped; ids are `BIGSERIAL` and never reused. | Migration 069 `git_webhook_deliveries`. |
| A3 | Real delivery volume per project stays small (one row per accepted event). | The sort would need a `(repo_id, id)` index before retention lands. | `00` D1/D3; NFR3 bounds the page. |
| A4 | The UI slice builds on the `fg-64` card (#334). | The viewer would need its own host section or wait for `fg-64`. | `fg-64` PR #334; `00` D4. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Slice A (this PR) | Read-only `GitWebhookService.listDeliveries` with cursor/limit validation and unit tests; no route yet | `backend/src/services/GitWebhookService.js` |
| Slice B | Owner-only `GET .../webhook/deliveries`, Joi query schema, route/controller, real-DB coverage and the regenerated spec/client for the live path | `backend/src/api/git.js`, `controllers/gitController.js`, `validators/git.js` |
| Slice C (UI) | OpenAPI 200 schema + regeneration, hand-written client/validator, contract row and the card list; depends on `fg-64` (#334) for the card | `frontend/src/api/git.ts`, `WebhookSettingsCard.vue`, `openapi-spec.js` |
| DB | Read-only query; no migration | migration 069 table and indexes |
| Auth/permissions | Reuses the owner/super-admin project gate; no new permission | `gitController.requireProjectAccess` |
| Rollback | Revert the slice; the table and receiver are unchanged | git revert |
