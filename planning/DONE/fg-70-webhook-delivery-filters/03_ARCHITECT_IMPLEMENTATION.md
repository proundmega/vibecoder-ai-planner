# 03 — Implementation (fg-70)

> Requirements live in `01`; design and failure modes in `02`; status,
> evidence and deferred scope in `00`. This document owns the work order, lane
> accounting, per-file changes, verification matrix, review record and results.

## Plan

Four slices keep every code lane under the 8-file / 400-line review budget.
Slices A→C are stacked (each later slice builds on the earlier one).

- **Slice A:** `listDeliveries` filters, Joi query schema, controller
  pass-through, route JSDoc and the service/route unit tests.
- **Slice B:** real-DB filter coverage, regenerated spec and generated client.
- **Slice C:** card filter controls, paging reset and the initial-load Retry.
- **Review follow-up:** delivery-page Retry for a failed first/filter
  request and the stale 400 description.
- **Slice D:** closeout.

## Lane accounting

| Slice | Files | Changed lines | Budget |
|---|---|---|---|
| A | 6 (service, validator, controller, route, service test, route test) | 167 | ≤ 8 files / 400 lines |
| B | 3 (integration test, generated spec, generated client) | 97 | ≤ 8 files / 400 lines |
| C | 4 (client, card, card tests, client tests) | 328 | ≤ 8 files / 400 lines |
| Follow-up | 5 (card, card tests, route JSDoc, generated spec, generated client) | 87 | ≤ 8 files / 400 lines |

Planning documents are the only exemption. Slice B counts the regenerated
artifacts because they change with the route.

## Per-file changes

| File | Action | Slice | Change |
|---|---|---|---|
| `backend/src/services/GitWebhookService.js` | MODIFY | A | `outcome`/`event`/`ticketId` predicates as bind parameters, after the repo scope and before the cursor. |
| `backend/src/validators/git.js` | MODIFY | A | `outcome` enum, bounded trimmed `event`, bounded `ticketId` reusing `idPathParam`. |
| `backend/src/controllers/gitController.js` | MODIFY | A | Forward the three query filters. |
| `backend/src/api/git.js` | MODIFY | A | OpenAPI query parameters for the filters. |
| `backend/src/__tests__/gitWebhookDeliveries.test.js` | MODIFY | A | Filter predicates, independence, parameterization and audit-only coverage. |
| `backend/src/__tests__/gitWebhookRoutes.test.js` | MODIFY | A | Forwarding and 400-before-handler coverage for the filters. |
| `backend/src/__tests__/integration/gitWebhookReceiver.integration.test.js` | MODIFY | B | Real-DB filtered listing and scoping. |
| `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/services/GitService.ts` | MODIFY | B | Regenerated spec/client for the new query options. |
| `frontend/src/api/git.ts` | MODIFY | C | Filter options on `listWebhookDeliveries`. |
| `frontend/src/components/WebhookSettingsCard.vue` | MODIFY | C | Filter controls, paging reset, filter-aware empty state, initial Retry. |
| `frontend/src/__tests__/webhookSettings.test.ts` | MODIFY | C | Filters, paging with filters, empty-filter state and initial Retry. |
| `frontend/src/__tests__/git.test.js` | MODIFY | C | Client URL with filters. |
| `planning/fg-70-webhook-delivery-filters/*` | CREATE | A–D | This suite. |

## Dependencies

`fg-63` delivery table/receiver; `fg-65` listing endpoint and card. Slices B
and C build on A's validator/contract.

## Migration notes

No migration and no index. The change is a read-only, additive query.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `gitWebhookDeliveries.test.js`, `gitWebhookRoutes.test.js` | combined filters become bind parameters in order; each filter is independent; the route forwards them | `cd backend && npx jest src/__tests__/gitWebhookDeliveries.test.js src/__tests__/gitWebhookRoutes.test.js --runInBand` |
| FR2 | Backend route + integration | `gitWebhookRoutes.test.js`, `integration/gitWebhookReceiver.integration.test.js` | unknown outcome, bad ticket id and long event return 400 before the handler; 403/404 unchanged; real rows filter correctly | `cd backend && npx jest src/__tests__/gitWebhookRoutes.test.js --runInBand`; `npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookReceiver.integration.test.js --runInBand` |
| FR3 | Frontend | `webhookSettings.test.ts`, `git.test.js` | filter controls issue the right query, reset the cursor, survive Load more and show a filter-aware empty state | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts src/__tests__/git.test.js` |
| FR4 | Frontend | `webhookSettings.test.ts` | an initial read failure renders Retry and a successful retry clears the error | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |
| NFR1 | Backend unit | `gitWebhookDeliveries.test.js` | the SELECT list is unchanged and carries no payload hash/body | `cd backend && npx jest src/__tests__/gitWebhookDeliveries.test.js --runInBand` |
| NFR2 | Backend unit | `gitWebhookDeliveries.test.js` | hostile filter text stays a bind parameter and never enters the SQL | `cd backend && npx jest src/__tests__/gitWebhookDeliveries.test.js --runInBand` |
| NFR3 | Frontend contract | `api-contract.test.ts` | the page shape is unchanged with the additive query | `cd frontend && npx vitest run src/__tests__/api-contract.test.ts` |
| NFR4 | Frontend | `webhookSettings.test.ts` | no timer/polling path is introduced | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |

Name tests with the requirement ID (`FR1`) so `fg-51` can map the evidence.

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/gitWebhookDeliveries.test.js src/__tests__/gitWebhookRoutes.test.js --runInBand
cd backend && npm test
cd backend && npm run lint
cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts src/__tests__/git.test.js
```

## Review checklist

- [ ] Filters are bind parameters and always scoped by `project_id`/`repo_id`
- [ ] Validation runs before any delivery query
- [ ] Paging keeps the filters and resets on a filter change
- [ ] The page contract is unchanged
- [ ] No polling path is added (`00` D1)

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None. Self-check: predicate order, parameterization, 400 ordering, paging reset. | — | — |
| 1 | independent reviewer (post-merge) | Non-blocking: (1) a failed first delivery page or filter request had no Retry (the button needed rows or `hasMore`); (2) the 400 description still said “Invalid provider, limit or cursor”. | (1) the button renders on any `deliveriesError` and retries from the top when no rows are loaded; (2) the route/generated description now names the filters, both with tests/regeneration. | fixed in this PR |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-02 | `8e0e3b49` | Backend 197 suites / 2727 tests; lint 0 errors | Slice A: additive outcome/event/ticketId filters as bind parameters, Joi 400s before the query, route JSDoc; unit/route coverage for predicate order, independence, parameterization and audit-only columns. |
| 2026-12-02 | `9de6cdb4` | Integration 20 tests (real DB); frontend typecheck + contract 42; lint 0 errors | Slice B: real-DB filtered listing (outcome/event/ticket, combined, empty and filtered cursor), regenerated spec/generated client for the additive query options. |
| 2026-12-02 | `0f009108` | Frontend 72 files / 671 tests; contract 42; typecheck/build clean; lint 0 errors | Slice C: outcome/event/ticket filters with cursor reset, filters kept on Load more, filter-aware empty state, and the initial-read Retry; client options omit empty filters. |
| 2026-12-02 | `e5fca694` | Frontend 72 files / 673 tests; contract 42; typecheck/build clean; lint 0 errors | Review follow-up: Retry for a failed first delivery page or filter request (rows still kept on a paging failure) and the refreshed 400 description with regenerated spec/client. Suite closeout. |
