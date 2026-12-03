# 03 — Implementation (fg-65)

> Requirements live in `01`; design and failure modes in `02`; status,
> evidence and deferred scope in `00`. This document owns the work order, lane
> accounting, per-file changes, verification matrix, review record and results.

## Work order

Three slices keep every code lane under the 8-file / 400-line review budget.

- **Slice A (#337):** `GitWebhookService.listDeliveries`, the audit mapper,
  the bounded cursor parser and the service unit tests.
- **Slice B (#340, merged into the A branch; A+B shipped in #337):**
  controller, route, Joi query schema (reusing the bounded `idPathParam`
  cursor check), route unit tests, real-DB tests and the regenerated
  spec/client.
- **Slice C (#345, C1–C3; #347/#348 merged into the stack):** C1 is the 200
  schema + regenerated client; C2 adds the hand-written client, validator and
  contract row; C3 the card list on top of `fg-64` (#334/#342). The post-merge
  review nits are #351.

## Lane accounting

| Slice | Files | Changed lines | Budget |
|---|---|---|---|
| A | 2 code/test (`GitWebhookService.js`, `gitWebhookDeliveries.test.js`) | 317 | ≤ 8 files / 400 lines |
| B | 7 (controller, route, validator, route test, integration test, spec JSON, generated client) | 328 | ≤ 8 files / 400 lines |
| C | 3 lanes: C1 7 files, C2 4, C3 3 | 173 / 206 / 259 | ≤ 8 files / 400 lines each |

Planning documents are the only exemption. Slice B counts the regenerated
spec/client because they change with the route.

## Per-file changes

| File | Action | Slice | Change |
|---|---|---|---|
| `backend/src/services/GitWebhookService.js` | MODIFY | A | `listDeliveries`, `mapDeliveryRow`, `parseDeliveryCursor` (bounded to the `BIGSERIAL` maximum). |
| `backend/src/__tests__/gitWebhookDeliveries.test.js` | CREATE | A | Active-repo resolution, mapping, pagination, boundary/out-of-range cursor, provider/repo errors. |
| `backend/src/controllers/gitController.js` | MODIFY | B | `listWebhookDeliveries` handler with the owner gate. |
| `backend/src/api/git.js` | MODIFY | B | `GET .../webhook/deliveries` and OpenAPI JSDoc (description-only response). |
| `backend/src/validators/git.js` | MODIFY | B | `webhookDeliveriesSchema`; `before` reuses the bounded `idPathParam` check. |
| `backend/src/api/openapi-spec.js` | MODIFY | C | `GitWebhookDelivery`/`GitWebhookDeliveryPage` schemas and the 200 response ref. |
| `backend/src/__tests__/gitWebhookRoutes.test.js` | MODIFY | B | Route status/permission/validation cases incl. the cursor boundary. |
| `backend/src/__tests__/integration/gitWebhookReceiver.integration.test.js` | MODIFY | B | Real-DB listing, cursor and project scoping. |
| `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/*` | MODIFY | B | Regenerated spec/client for the live path; C regenerates again after adding the 200 schema. |
| `frontend/src/api/git.ts`, `validator.ts`, `WebhookSettingsCard.vue` | MODIFY | C | Client types/functions, validator and card list. |
| `frontend/src/__tests__/webhookSettings.test.ts`, `api-contract.test.ts` | MODIFY | C | Card list/pagination/empty/error and contract rows. |
| `planning/fg-65-webhook-delivery-api/*` | CREATE | A–C | This suite. |
| `planning/DONE/fg-63-webhook-review-state/00_ARCHITECT_CHECKLIST.md` | MODIFY | A | D2 points at `fg-64`/`fg-65`. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `gitWebhookDeliveries.test.js`, `gitWebhookRoutes.test.js` | active repo resolved and newest-first rows mapped; the owner route returns 200 with the default limit | `cd backend && npx jest src/__tests__/gitWebhookDeliveries.test.js src/__tests__/gitWebhookRoutes.test.js --runInBand` |
| FR2 | Backend unit | `gitWebhookDeliveries.test.js`, `gitWebhookRoutes.test.js` | default/capped limit, exclusive `before`, `hasMore`; both layers accept `9223372036854775807` and reject `9223372036854775808` with 400 | `cd backend && npx jest src/__tests__/gitWebhookDeliveries.test.js src/__tests__/gitWebhookRoutes.test.js --runInBand` |
| FR3 | Backend unit | `gitWebhookDeliveries.test.js`, `gitWebhookRoutes.test.js` | unsupported provider 400, no repo 404, provider normalization; route 403 with no delivery call, super admin allowed, 400/404 mapping | `cd backend && npx jest src/__tests__/gitWebhookDeliveries.test.js src/__tests__/gitWebhookRoutes.test.js --runInBand` |
| FR4 | Frontend (slice C) | `frontend/src/__tests__/webhookSettings.test.ts` | card lists deliveries, loads more with the cursor, renders empty/error | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |
| NFR1 | Backend unit | `backend/src/__tests__/gitWebhookDeliveries.test.js` | selected/mapped fields exclude `payload_sha256`, body, secret and reviewer data | `cd backend && npx jest src/__tests__/gitWebhookDeliveries.test.js --runInBand` |
| NFR2 | Backend unit (slice A) + integration (slice B) | `gitWebhookDeliveries.test.js`, `integration/gitWebhookReceiver.integration.test.js` | the query filters `project_id` + `repo_id`; another project's delivery is not returned | `cd backend && npx jest src/__tests__/gitWebhookDeliveries.test.js --runInBand`; `npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookReceiver.integration.test.js --runInBand` |
| NFR3 | Backend unit | `backend/src/__tests__/gitWebhookDeliveries.test.js` | the query reads `limit + 1` and is ordered by id | `cd backend && npx jest src/__tests__/gitWebhookDeliveries.test.js --runInBand` |

Name tests with the requirement ID (`FR1`) so `fg-51` can map the evidence.

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/gitWebhookDeliveries.test.js --runInBand
cd backend && npm test
cd backend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None. Self-check: mapping, pagination, cursor boundary, scoping, provider errors. | — | — |
| 1 | independent reviewer | (1) the single lane was 507 code lines over the 400-line budget; (2) an out-of-range `before` passed validation and PostgreSQL raised a cast error → 500; (3) readiness/status claims were ahead of state (`fg-63` D2 still open, plan-merged checked, retention decision blank). | (1) split into slices A (service) and B (route/integration/generated), each under 400 lines; (2) the service cursor parser now bounds to `9223372036854775807` and rejects larger values with 400, with boundary tests; slice B reuses the bounded `idPathParam`; (3) `fg-63` D2 now points at `fg-64`/`fg-65`, Plan merged is unchecked until #337 merges, and the retention decision is answered. Also counted the generated files in slice B, corrected the "403 without a query" wording and recorded the 200-schema deferral. | complete (A+B shipped in #337) |
| 2 | independent reviewer (slice C) | Non-blocking: (1) a load-more failure hid the loaded rows and removed the retry; (2) a provider switch kept the previous URL/actions while the new read was pending and an in-flight old page could repopulate the list; (3) an unknown outcome was coerced to `failed`. | (1) the rows stay, the error renders inline and the button becomes Retry; (2) `load()` clears `info` and bumps `deliverySeq`; (3) the normalizer rejects the unknown outcome, all with regression tests. | fixed in #351 |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-02 | `27012676` | Backend 196 suites / 2679 tests; lint 0 errors | Slice A: FR1–FR3/NFR1–NFR3 service-level cases pass, including the `9223372036854775807`/`9223372036854775808` cursor boundary; the route, real-DB and UI rows land with slices B/C. |
| 2026-12-02 | `0fd1ec98` | Backend 196 suites / 2688 tests; lint 0 errors | Merged `origin/master` (#335/#336/#338). The card suite was temporarily renumbered to `fg-66` and later restored to `fg-64` after #341 renumbered the merge-revert suite to `fg-67`. Behavior unchanged. |
| 2026-12-02 | `183b4c20` | Backend 196 suites / 2702 tests; integration 31 suites / 276 tests (1 skipped); lint 0 errors | Slice B: the owner route, Joi query schema (bounded cursor), 403 with no delivery call, 400/404, real-DB ordering/cursor/project scoping and the regenerated spec/client for the live path. FR4 and the 200 schema/contract row remain slice C. |
| 2026-12-02 | `287e3fe9` | Backend spec/client regenerated (no runtime change); frontend typecheck + contract 40 | C1: `GitWebhookDelivery`/`GitWebhookDeliveryPage` schemas and the 200 response ref; the generated client returns a typed page. C2/C3 remain. |
| 2026-12-02 | `b409eaf5` | Frontend 72 files / 657 tests; contract 42; typecheck/build clean; lint 0 errors | C2: `listWebhookDeliveries` (limit/before + normalization), the `GitWebhookDeliveryPage` validator and two contract rows; the card list remains C3. |
| 2026-12-02 | `4cabf5cd` | Frontend 72 files / 661 tests; contract 42; typecheck/build clean; lint 0 errors | C3: the card lists deliveries with event/outcome/ticket/review/reason and time, pages with `before`, and keeps the webhook state visible on an empty/error list. FR4 is complete. |
| 2026-12-02 | `386bae87` | Frontend 72 files / 661 tests; contract 42; typecheck/build clean; lint 0 errors | Slice C merged (C1–C3 folded into #345): typed delivery page, hand-written client/validator/contract and the card list. FR4 and `00` D4/D5 complete. |
| 2026-12-02 | `10028014` (reviewed head `fb12fb4e`) | Frontend 72 files / 665 tests; contract 42; typecheck/build clean; lint 0 errors | Post-merge review nits (#351): paging failure keeps the rows with an inline Retry, a provider switch clears the stale state and invalidates in-flight pages, and an unknown outcome is rejected. |
