# 03 — Implementation (fg-47)

> **Owns:** work order, per-file changes, verification matrix, results.
> **Not here:** design rationale (`02`), exact signatures (`04`), status (`00`).

## Plan

Ordered slices. Each slice is independently verifiable.

1. **Schema and config** — add `review_pass`, `parent_attempt_id`,
   `trigger_reason`, `prompt_version`; migrate the completed-attempt unique
   index to include `review_pass`; add `SECOND_REVIEW_*` config. Verify:
   migration/rollback + config tests.
2. **Second-pass runner** — run the reviewer with a different
   model/provider, a separate workspace/context and read-only tools. Verify:
   the runner cannot write/merge; a model fallback is recorded.
3. **Trigger and cost caps** — implement `SECOND_REVIEW_TRIGGER`, token/time
   caps and skip reasons. Verify: high-risk/disagreement trigger; cap-exceeded
   path.
4. **Aggregation and blocking** — dedupe by stable key, max severity, merge
   evidence, advisory vs blocking. Verify: one finding per key; advisory does
   not gate; disagreement escalates.
5. **Fix-loop integration** — create/extend one `fg-32` fix request; re-review
   the new SHA with both passes; keep `FIX_MAX_ROUNDS`. Verify: no duplicate
   fix request; bounded rounds.
6. **Observability** — emit per-pass events/metrics and a review record.
   Verify: pass/model/tokens/duration/findings are queryable; `fg-41` can
   correlate them.
7. **Tests and docs** — unit/contract tests, a calibration fixture, README/env
   docs, and the rollout flags.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/082_review_pass.sql` | CREATE | Add pass/trigger/prompt columns; replace the completed-attempt unique index. |
| `backend/src/migrations/082_review_pass_rollback.sql` | CREATE | Restore the original index and drop the columns. |
| `backend/src/services/ReviewService.js` | MODIFY | Pass discriminator, trigger decision, aggregation, escalation. |
| `backend/src/services/ReviewAggregator.js` | CREATE | Dedupe/merge findings; blocking policy. |
| `backend/src/services/SecondReviewPolicy.js` | CREATE | `SECOND_REVIEW_*` config, trigger policy, pass identity, caps. |
| `backend/src/api/review.js` | MODIFY | Slice 2a: `POST /tickets/:id/review/second-pass` decision endpoint. |
| `backend/src/validators/reviewAttempt.js` | MODIFY | Slice 2a: `parentAttemptId`/`files` body schema. |
| `backend/src/__tests__/secondPassRoute.test.js` | CREATE | Slice 2a: decision/pass/fallback and parent scoping. |
| `agent/src/main/java/.../SecondReviewProcessor.java` | CREATE | Read-only second-pass runner. |
| `agent/src/main/java/.../ReviewPrompt.java` | MODIFY | Second-pass rubric/version. |
| `backend/src/__tests__/reviewPass.test.js` | CREATE | Schema, trigger, aggregation, blocking, caps. |
| `backend/src/__tests__/integration/reviewPass.test.js` | CREATE | Real Postgres/HTTP pass lifecycle. |

## Dependencies

- `fg-31` — primary reviewer, attempts/findings schema, read-only harness.
- `fg-32` — fix requests, rounds, escalation.
- `fg-34` — sandbox for the second-pass runner.
- `fg-37` — calibration corpus and false-positive measurement.
- `fg-41` — events/metrics correlation.
- `fg-38` — hard cost caps when available.

## Verification matrix (canonical)

One row per requirement from `01`. A requirement with no row is not done.

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | backend unit | `backend/src/__tests__/reviewPass.test.js` | mode off/advisory/blocking | `npm test` |
| FR2 | agent/contract | `agent/src/test/.../SecondReviewProcessorTest.java` | read-only, separate identity/context | `mvn test` |
| FR3 | backend unit | `backend/src/__tests__/reviewPass.test.js` | different model/provider + fallback | `npm test` |
| FR4 | backend integration | `backend/src/__tests__/integration/reviewPass.test.js` | pass/model/prompt/evidence persisted | `npm run test:integration` |
| FR5 | backend unit | `backend/src/__tests__/reviewPass.test.js` | dedupe, max severity, both evidence sets | `npm test` |
| FR6 | backend unit | `backend/src/__tests__/reviewPass.test.js` | blocking gates; advisory does not | `npm test` |
| FR7 | backend integration | `backend/src/__tests__/integration/reviewPass.test.js` | fix -> new SHA -> both passes re-review | `npm run test:integration` |
| FR8 | backend unit | `backend/src/__tests__/reviewPass.test.js` | trigger matrix + token/time caps | `npm test` |
| FR9 | backend unit | `backend/src/__tests__/reviewPass.test.js` | per-pass events/metrics fields | `npm test` |
| FR10 | backend unit | `backend/src/__tests__/reviewPass.test.js` | disagreement/security/cap escalation | `npm test` |
| NFR1 | agent/contract | `agent/src/test/.../SecondReviewProcessorTest.java` | no write/merge/approve tools | `mvn test` |
| NFR2 | backend unit | `backend/src/__tests__/reviewPass.test.js` | secret redaction on capture/storage | `npm test` |
| NFR3 | backend unit | `backend/src/__tests__/reviewPass.test.js` | prompt/model/trigger version recorded | `npm test` |
| NFR4 | backend unit | `backend/src/__tests__/reviewPass.test.js` | cap-exceeded terminates without retry | `npm test` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary / second | None; author self-check. | — | — |
| 1 | independent reviewer | High-risk CamelCase service files were missed; a second pass accepted a parent from another ticket/SHA; the disagreement trigger ignored the primary's blocking findings. | Fixed in `fdfc00e5`: filename-aware high-risk patterns, parent ticket/SHA/pass/status verification plus a DB CHECK, primary-blocking-aware disagreement trigger, mode-aware aggregation and stricter caps. | pass (#517) |
| 2 | independent reviewer | Advisory mode disabled the primary reviewer's blocking findings during aggregation. | Fixed in `0121642a`: the aggregate gate is `primaryBlocking || (mode === 'blocking' && secondBlocking)`; mode is validated; high-risk tokens also cover Authorization/Migration/Contract services. | pass (#517) |

## Review checklist

- [ ] Every `FR*`/`NFR*` has a passing row in the matrix
- [ ] Error paths and edge cases are covered, not only the happy path
- [ ] The completed-attempt unique index includes `review_pass`
- [ ] The second pass cannot write, push, merge or approve
- [ ] Aggregation preserves both evidence sets and escalates disagreement
- [ ] No secret, `.env`, `Jenkinsfile`, or unrelated file touched
- [ ] `check-planning.js` passes; no status/claim/index mismatch
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match `00`

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-11 | `dea0abca` | 213 backend suites / 3073 tests; real-PG schema test 2/2 | Slice 1: migration 082 adds `review_pass`, `parent_attempt_id`, `trigger_reason`, `prompt_version` and makes the completed index pass-aware; `ReviewAttemptStore` starts/links second passes and finds them independently. `SecondReviewPolicy` parses `SECOND_REVIEW_*`, applies `off|advisory|blocking` and `always|high_risk|disagreement|off`, skips docs-only changes, records pass independence and enforces token/duration caps. `ReviewAggregator` dedupes by stable key, keeps max severity and both evidence sets, separates blocking from advisory and flags blocking-class disagreement for escalation. Runner, fix-loop and observability wiring remain. |
| 2026-12-11 | `fdfc00e5` | 213 backend suites / 3076 tests; real-PG review-pass test 4/4 | Review fix: high-risk matching now covers CamelCase services (`PermissionService`, `ProviderService`, `HarnessRunService`, `HarnessAuditService`, `BillingService`, `GitHubAppAuthService`) while rejecting `AuthorService`; the second pass verifies its parent is the completed primary for the same ticket and SHA (unit + real-PG cross-ticket/cross-SHA, plus a `CHECK` for second-pass parents); `disagreement` no longer duplicates `high_risk` when the primary already blocks. Aggregation takes the active mode (`advisory` records but does not gate), severity is a total order, explicit disagreement flags survive, and caps reject non-finite input. |
| 2026-12-11 | `0121642a` | 213 backend suites / 3078 tests | Review fix: `ReviewAggregator` now derives `primaryBlocking`/`secondBlocking` from each pass's evidence. The primary gate always applies; `SECOND_REVIEW_MODE=advisory` only suppresses the second pass's blocking findings. Unknown modes throw, and high-risk matching also covers Authorization/Migration/Contract service files. Tests cover primary-only, second-only, both and blocking-mode combinations. |
| 2026-12-11 | `cec25656` | `secondPassRoute.test.js` (5); OpenAPI/client generated | Slice 2a: the decision API loads a completed primary attempt and its findings, applies `SECOND_REVIEW_*`, and returns the trigger plus the resolved pass/fallback. The agent runner is next. |
