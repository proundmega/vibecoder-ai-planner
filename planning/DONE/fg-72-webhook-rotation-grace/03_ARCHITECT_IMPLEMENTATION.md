# 03 — Implementation (fg-72)

> Requirements live in `01`; design and failure/security analysis in `02`;
> status, evidence and deferred scope in `00`. This document owns the work
> order, per-file changes, verification matrix, review record and results.

## Work order

1. **Migration** — add the previous-secret columns and rollback; register 075
   after 074.
2. **Rotation** — move the current encrypted secret to the previous columns
   with the configured expiry; `0` clears them.
3. **Receiver** — select the previous columns and fall back to the previous
   secret only after the current secret fails and only before expiry.
4. **Config** — validate `GIT_WEBHOOK_SECRET_GRACE_SECONDS` (default 86400,
   non-negative; `0` disables).
5. **Tests** — unit rotation/fallback/env, real-DB rotation/expiry and
   migration apply/rollback.
6. **Docs** — this suite and the fg-63 D5 row; the fg-72 index row is added at
   closeout.

Lane size: one migration, two service changes, env wiring, unit/real-DB tests
and docs. The receiver and rotation changes are small and tightly coupled to
the same grace contract; tests account for most of the diff.

## Per-file changes

| File | Action | Phase | Change |
|---|---|---|---|
| `backend/src/migrations/075_git_webhook_rotation_grace.sql` | CREATE | M | Previous-secret encrypted value and expiry columns |
| `backend/src/migrations/075_git_webhook_rotation_grace_rollback.sql` | CREATE | M | Drop the two columns |
| `backend/src/migrations/apply.js` | MODIFY | M | Register 075 after 074 |
| `backend/src/services/GitProjectService.js` | MODIFY | S | Rotation copies the current secret and sets the expiry from the env |
| `backend/src/services/GitWebhookService.js` | MODIFY | S | Select the previous columns, verify the previous secret inside the window, and skip it immediately when grace is `0` |
| `backend/src/utils/webhookSecretGrace.js` | CREATE | S | Shared default/clamp/parser used by rotation and the receiver |
| `backend/src/utils/envValidation.js` | MODIFY | W | Validate `GIT_WEBHOOK_SECRET_GRACE_SECONDS` (default 86400, non-negative) |
| `docker-compose.yml` | MODIFY | W | Forward `GIT_WEBHOOK_SECRET_GRACE_SECONDS` (default 86400) to the API |
| `.env.example` | MODIFY | D | Document the 86400 default and `0` opt-out |
| `README.md` | MODIFY | D | Env table row for the grace window |
| `backend/src/__tests__/gitWebhookComposeWiring.test.js` | MODIFY | T | Forwarding, 86400 default and explicit 0 |
| `backend/src/__tests__/gitWebhooks.test.js` | MODIFY | T | Rotation SQL/default/0 and receiver fallback/expiry/no-row |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | T | Grace default/0/negative |
| `backend/src/__tests__/integration/gitWebhookMigration.test.js` | MODIFY | T | 075 registration, apply and rollback |
| `backend/src/__tests__/integration/gitWebhookRotationGrace.integration.test.js` | CREATE | T | Real-DB rotation, old-secret acceptance, expiry rejection, second rotation |
| `planning/fg-72-webhook-rotation-grace/*` | CREATE | D | This suite |
| `planning/DONE/fg-63-webhook-review-state/00_ARCHITECT_CHECKLIST.md` | MODIFY | D | Point D5 at fg-72 (#363) |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | D | fg-72 index row at closeout |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + env + Compose | `gitWebhooks.test.js`, `envValidation.test.js`, `gitWebhookComposeWiring.test.js` | default 86400/0 rotation SQL; API-clock expiry and 30-day clamp; grace `0` rejects a stored previous secret immediately while the current secret still works; env default/zero/negative; Compose forwards, defaults 86400 and preserves 0 | `cd backend && npx jest src/__tests__/gitWebhooks.test.js src/__tests__/envValidation.test.js src/__tests__/gitWebhookComposeWiring.test.js --runInBand` |
| FR2 | Backend unit + integration | `gitWebhooks.test.js`, `integration/gitWebhookRotationGrace.integration.test.js` | previous secret accepted inside the window; rejected after expiry/no expiry/grace `0`; 401 writes no row; current secret preferred | `cd backend && npx jest src/__tests__/gitWebhooks.test.js --runInBand`; `npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookRotationGrace.integration.test.js --runInBand` |
| FR3 | Backend integration | `integration/gitWebhookRotationGrace.integration.test.js` | second rotation replaces the previous generation; the original generation is rejected; read/rotate responses expose no previous secret | `cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookRotationGrace.integration.test.js --runInBand` |
| FR4 | Backend integration | `integration/gitWebhookMigration.test.js` | 075 registered after 074; columns apply and roll back | `cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookMigration.test.js --runInBand` |
| NFR1 | Backend unit + integration | `gitWebhooks.test.js`, `integration/gitWebhookRotationGrace.integration.test.js` | the previous secret is encrypted, never returned by the rotate/read result and absent from logs | `cd backend && npx jest src/__tests__/gitWebhooks.test.js --runInBand` |
| NFR2 | Backend unit | `gitWebhooks.test.js` | fallback only after current failure and only before expiry; both failures are 401 with no delivery insert | `cd backend && npx jest src/__tests__/gitWebhooks.test.js --runInBand` |
| NFR3 | Backend unit + integration | `gitWebhooks.test.js`, `integration/gitWebhookRotationGrace.integration.test.js` | `0` clears the previous secret; expired previous ignored/overwritten; grace clamped to 30 days; current secret never expires | `cd backend && npx jest src/__tests__/gitWebhooks.test.js --runInBand`; `npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookRotationGrace.integration.test.js --runInBand` |
| NFR4 | Backend unit + integration | all four test files | rotation/fallback/env/migration/real-DB coverage | `cd backend && npx jest src/__tests__/gitWebhooks.test.js src/__tests__/envValidation.test.js --runInBand`; `npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookRotationGrace.integration.test.js src/__tests__/integration/gitWebhookMigration.test.js --runInBand` |

Name tests with the requirement ID (`FR1`) so `fg-51` can map the evidence.

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/gitWebhooks.test.js src/__tests__/envValidation.test.js --runInBand
cd backend && npm test
cd backend && npm run lint
cd backend && npm run test:integration
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | Initial implementation reviewed locally | Unit/integration checks pass; grace default and one-generation policy documented. | — |
| 1 | independent reviewer | `GIT_WEBHOOK_SECRET_GRACE_SECONDS=0` was documented as an immediate kill switch, but the receiver only checked the stored expiry; an existing previous secret stayed valid until it expired. | Extracted the grace parser to `utils/webhookSecretGrace.js`; the receiver now skips the previous secret when grace is `0`, while the current secret still verifies. Added the after-rotation kill-switch and current-secret tests. | passed at `641a5a61`; merged `2bb85e71` (#363) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `a354f904` | Backend 198 suites / 2742 unit; integration 33 suites + 1 skipped / 287 tests + 1 skipped; lint 0 errors; planning check pass | FR1–FR4/NFR1–NFR4 pass: 24h default and `0` opt-out, Compose forwarding, API-clock expiry, rotation moves the current encrypted secret, the receiver accepts the previous secret only before expiry and writes no row on rejection, a second rotation replaces the previous generation, and 075 applies/rolls back. |
| 2026-12-03 | `641a5a61` | `gitWebhooks.test.js` 28/28; lint clean | Independent review fix: grace `0` now skips a stored previous secret immediately, the current secret still verifies, and the logger assertion covers the previous secret. |
| 2026-12-03 | `2bb85e71` | Jenkins PR-363 #10 SUCCESS; backend 198/2744; lint 0 | Merged as #363; the grace-0 kill switch and docs close fg-63 D5. |
