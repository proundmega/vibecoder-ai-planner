# 03 — Implementation (fg-181)

## Plan

1. Add migration 107 + rollback, attention state/saved-view service methods,
   validators, controller/routes and tests — verify targeted Jest suite and a
   disposable PostgreSQL apply/rollback.
2. Add `PortfolioAttentionStreamService`, SSE route and stream tests (auth,
   filters, heartbeat, updates, limits, cleanup, redaction) — verify Jest.
3. Add frontend API state/view/stream clients, Dashboard SSE reconnect/fallback
   and attention inbox controls/tests — verify Vitest, typecheck, lint, build.
4. Regenerate OpenAPI/frontend client artifacts, update contract tests and run
   full local verification; record results.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/107_portfolio_attention_state.sql`, `107_portfolio_attention_state_rollback.sql` | CREATE | Per-user attention state and saved view tables/indexes + rollback. |
| `backend/src/migrations/apply.js` | MODIFY | Register migration 107 after 098. |
| `backend/src/services/PortfolioService.js` | MODIFY | Annotate/filter attention state, idempotent state mutation/list, saved view list/save/delete. |
| `backend/src/services/PortfolioAttentionStreamService.js` | CREATE | Bounded SSE connection lifecycle, snapshot/update/heartbeat, sanitization, limits/cleanup. |
| `backend/src/validators/portfolio.js` | CREATE | Joi schemas for overview/attention/stream/state/views. |
| `backend/src/controllers/portfolioController.js`, `backend/src/api/portfolio.js` | MODIFY | Stream/state/views handlers, OpenAPI docs and routes. |
| `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/services/PortfolioService.ts` | MODIFY | Regenerated spec/client artifacts. |
| `backend/src/__tests__/portfolioAttentionState.test.js`, `portfolioAttentionStream.test.js`, `portfolioAttentionMigration.test.js`, `openapiPortfolioContract.test.js` | CREATE | Backend service/stream/migration/contract tests with requirement IDs. |
| `backend/src/__tests__/portfolioService.test.js`, `portfolioRoutes.test.js` | MODIFY | State query count and route coverage for stream/state/views. |
| `backend/src/__tests__/integration/portfolioAttentionState.integration.test.js` | CREATE | Real-PG migration constraints/upsert/rollback round-trip. |
| `frontend/src/api/portfolio.ts` | MODIFY | Typed state/view clients, SSE parser/fetch stream opener, state filter. |
| `frontend/src/views/Dashboard.vue` | MODIFY | SSE consume/reconnect/backoff/polling fallback and stream status. |
| `frontend/src/components/PortfolioAttentionInbox.vue` | MODIFY | State filter, mark-read/unread/dismiss/restore and saved view controls. |
| `frontend/src/__tests__/portfolioStream.test.ts` | CREATE | SSE parser/auth/error/fallback tests. |
| `frontend/src/__tests__/portfolioApi.test.ts`, `portfolioMissionControl.test.ts`, `dashboardPortfolio.test.js`, `templateRefAccess.test.ts`, `autonomySampling.test.ts` | MODIFY | API/SSE/UI/state/views coverage and updated portfolio mocks. |
| `planning/fg-181-portfolio-attention-state/` | CREATE | Planning suite (00–03). |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index fg-181 status. |

## Migration notes

- File: `107_portfolio_attention_state.sql` + `107_portfolio_attention_state_rollback.sql`
- Apply order: registered in `SQL_FILES` after the existing registered
  migrations (`099_artifact_retention.sql`, `101_repo_profile_event_audit.sql`,
  `102_qa_signals.sql`) in `backend/src/migrations/apply.js`.
- Backfill/rollback risk: additive tables only; rollback drops only the two new
  tables and their indexes, never existing portfolio/source tables.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit/route | `backend/src/__tests__/portfolioAttentionStream.test.js`, `backend/src/__tests__/portfolioRoutes.test.js` | SSE auth/validation/visibility, snapshot/update/heartbeat frames, filters, limits, backpressure, cleanup, sanitized events | `cd backend && npx jest --runInBand src/__tests__/portfolioAttentionStream.test.js src/__tests__/portfolioRoutes.test.js` |
| FR2 | Frontend unit | `frontend/src/__tests__/portfolioStream.test.ts`, `frontend/src/__tests__/dashboardPortfolio.test.js` | SSE parser/auth, reconnect backoff, polling fallback, unmount cleanup, existing polling tests | `cd frontend && npx vitest run src/__tests__/portfolioStream.test.ts src/__tests__/dashboardPortfolio.test.js` |
| FR3 | Backend unit | `backend/src/__tests__/portfolioAttentionState.test.js`, `backend/src/__tests__/portfolioService.test.js` | Default unread, state annotation/filter, idempotent upsert, visibility/agent/invalid denial, source-read preservation | `cd backend && npx jest --runInBand src/__tests__/portfolioAttentionState.test.js src/__tests__/portfolioService.test.js` |
| FR4 | Backend unit + migration | `backend/src/__tests__/portfolioAttentionState.test.js`, `backend/src/__tests__/portfolioAttentionMigration.test.js` | Saved view list/save/delete, validation/cap/cross-user isolation, migration 107 registration/rollback contents | `cd backend && npx jest --runInBand src/__tests__/portfolioAttentionState.test.js src/__tests__/portfolioAttentionMigration.test.js` |
| FR5 | Frontend unit | `frontend/src/__tests__/portfolioMissionControl.test.ts`, `frontend/src/__tests__/portfolioApi.test.ts` | State mark-read/dismiss/restore/filter, saved view apply/save/delete/errors, API client query/mutation encoding | `cd frontend && npx vitest run src/__tests__/portfolioMissionControl.test.ts src/__tests__/portfolioApi.test.ts` |
| NFR1 | Backend unit/contract | `backend/src/__tests__/portfolioAttentionStream.test.js`, `backend/src/__tests__/portfolioRoutes.test.js`, `backend/src/__tests__/openapiPortfolioContract.test.js` | Auth/agent denial, hidden project 403, secret-free event/DOM payloads, config bounds, OpenAPI new paths + generated equality | `cd backend && npx jest --runInBand src/__tests__/portfolioAttentionStream.test.js src/__tests__/portfolioRoutes.test.js src/__tests__/openapiPortfolioContract.test.js` |
| NFR2 | Backend/frontend unit | `backend/src/__tests__/portfolioAttentionStream.test.js`, `frontend/src/__tests__/dashboardPortfolio.test.js` | Single-flight refresh, timer/listener cleanup, visibility-aware polling fallback, no overlapping refresh | `cd backend && npx jest --runInBand src/__tests__/portfolioAttentionStream.test.js` `cd frontend && npx vitest run src/__tests__/dashboardPortfolio.test.js` |
| NFR3 | Full suites/contract | `backend/src/__tests__/portfolioAttentionMigration.test.js`, `frontend/src/__tests__/api-contract.test.ts` | Migration unit+real-PG rollback, full backend/frontend suites, lint/typecheck/build, API contract | `cd backend && npx jest --runInBand src/__tests__/portfolioAttentionMigration.test.js` `cd frontend && npx vitest run src/__tests__/api-contract.test.ts` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author self-check | None. | — | — |
| 1 | independent read-only reviewer at `2d68163e` | Blocking: (1) SSE closed immediately on `write()===false` (normal backpressure at Node's 64KiB high-water mark), dropping valid 64–256KiB snapshot frames; (2) unfiltered `listAttentionStates` was not visibility-scoped, so membership loss did not hide state rows. | Fixed in `48bc32fc`: write(false) now waits for drain with bounded `drainTimeoutMs` and default buffer cap raised above default event size, closing only on bounded drain timeout / actual buffer or frame overflow; unfiltered state listing joins visible non-deleted projects and applies `VISIBILITY_PREDICATE`; added stream drain/large-snapshot/timeout tests, state SQL predicate test and a real-PG membership-loss integration test. | targeted backend 44/44, full backend 308 suites / 4082 tests and real-PG 2/2 passed; re-review pending |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `a296fa04` | Backend `npm test`: 297 suites / 3947 tests; frontend `npm test -- --run`: 95 files / 923 tests; migration 107 apply/rollback on disposable pgvector/pg17 + real-PG integration test passed; lint/typecheck/build passed; `node planning/verify-matrix.js --suite fg-181 --timeout 300`: 8/8 passed | Implementation PR #662 in review; unit/contract/matrix verification passed |
| 2026-12-30 | `52631b1a` | `bash scripts/verify-local.sh` passed: backend lint/syntax/helper tests/unit+coverage (297 suites / 3947 tests), frontend lint/typecheck/unit+coverage/build (95 files / 923 tests), API contract (45 tests), generated API artifacts, planning checks, agent 1773 tests (10 skipped, 0 failures); `node planning/verify-matrix.js --suite fg-181 --timeout 300` 8/8 passed; migration 107 apply/rollback on disposable pgvector/pg17 + real-PG `portfolioAttentionState.integration.test.js` passed | PR #662 in review; full local verification passed |
| 2026-12-31 | `48bc32fc` | Targeted backend `portfolioAttentionStream`/`portfolioAttentionState`/`portfolioRoutes`/`portfolioService`/`portfolioAttentionMigration` 44/44; full backend `npx jest --runInBand` 308 suites / 4082 tests; real-PG `portfolioAttentionState.integration.test.js` 2/2 on disposable pgvector/pg17 | PR #662 Round 1 blocking review findings fixed |
