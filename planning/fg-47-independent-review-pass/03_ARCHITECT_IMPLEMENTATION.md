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

**Slice 2 in this PR:** the read-only runner (item 2), aggregation/blocking
(item 4), the fix-loop handoff and disagreement escalation (item 5), and basic
pass events (item 6). The trigger decision is wired through
`SecondReviewPolicy`; token/time cap enforcement (item 3) is deferred to
**D7**, and carrying the second pass's prior findings into an incremental
re-review (item 5) is deferred to **D8**. Cross-provider credentials are
deferred to **D6**.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/082_review_pass.sql` | CREATE | Add pass/trigger/prompt columns; replace the completed-attempt unique index. |
| `backend/src/migrations/082_review_pass_rollback.sql` | CREATE | Restore the original index and drop the columns. |
| `backend/src/migrations/083_review_pass_events.sql` | CREATE | Pass timeline: selected/skipped/started/completed/failed/aggregated/escalated events with mode, trigger, provider, model and detail. |
| `backend/src/migrations/083_review_pass_events_rollback.sql` | CREATE | Drop the pass-event table and indexes. |
| `backend/src/services/SecondReviewService.js` | CREATE | Decision/trigger, aggregate and event persistence; the single owner of the policy/aggregator wiring. |
| `backend/src/services/ReviewAggregator.js` | CREATE (slice 1) | Dedupe/merge findings; blocking policy. |
| `backend/src/services/SecondReviewPolicy.js` | CREATE (slice 1) / MODIFY | `SECOND_REVIEW_*` config, trigger policy, pass identity; model-only independence marks a different model on the same provider as independent. |
| `backend/src/api/review.js` | MODIFY | Slice 2a: `POST /tickets/:id/review/second-pass` decision route (merged #535); slice 2b: aggregate and event write/read routes. |
| `backend/src/validators/reviewAttempt.js` | MODIFY | Slice 2a `parentAttemptId`/`files` decision schema; slice 2b pass-event schema. |
| `agent/src/main/java/.../ReviewWorker.java` | MODIFY | Second-pass runner, completed-primary resume, aggregate/gating, fix handoff and disagreement escalation. |
| `agent/src/main/java/.../ReviewPromptBuilder.java` | MODIFY | Carry `reviewPass` and add the decorrelated second-pass focus. |
| `agent/src/main/java/.../service/ApiService.java` | MODIFY | Second-pass start, decision, aggregate, event and escalation calls. |
| `backend/src/__tests__/secondPassRoute.test.js` | CREATE (slice 2a) / MODIFY | Decision route, nested decision/pass/caps response and parent scoping. |
| `backend/src/__tests__/reviewPass.test.js` | CREATE (slice 1) / MODIFY | Schema, policy, aggregation, caps, migration 083 and model-only independence. |
| `backend/src/__tests__/secondReviewService.test.js` | CREATE | Decision, aggregate, event ownership and fallback unit tests. |
| `backend/src/__tests__/secondReviewRoutes.test.js` | CREATE | Route validation and agent-auth tests. |
| `agent/src/test/java/.../ReviewWorkerTest.java` | MODIFY | Runner, blocking, escalation, skip/fallback, blocking-mode failure and resume tests. |
| `agent/src/test/java/.../ReviewPromptBuilderTest.java` | MODIFY | Second-pass focus prompt test. |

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
| FR1 | backend unit | `reviewPass.test.js` | mode off/advisory/blocking | `npm test` |
| FR2 | agent unit | `ReviewWorkerTest`, `ReviewTicketProcessorTest` | second runner is a separate read-only processor/context; no write/merge | `mvn test` |
| FR3 | backend unit + agent unit | `secondReviewService.test.js`, `ReviewWorkerTest` | model-only independence; provider-unavailable fallback is recorded | `npm test`; `mvn test` |
| FR4 | backend unit/route | `secondReviewService.test.js`, `secondReviewRoutes.test.js` | pass/model/prompt/evidence persisted and queryable | `npm test` |
| FR5 | backend unit | `reviewPass.test.js`, `secondReviewService.test.js` | dedupe, max severity, both evidence sets | `npm test` |
| FR6 | backend unit + agent unit | `reviewPass.test.js`, `ReviewWorkerTest` | blocking gates; advisory does not; second critical requests changes | `npm test`; `mvn test` |
| FR7 | agent unit | `ReviewWorkerTest` | completed SHA resumes the second pass; both passes rerun on a new SHA; prior-finding context deferred (D8) | `mvn test` |
| FR8 | backend unit | `secondReviewService.test.js` | trigger matrix; caps parsed, enforcement deferred (D7) | `npm test` |
| FR9 | backend unit | `secondReviewService.test.js` | selected/skipped/aggregated/lifecycle pass events | `npm test` |
| FR10 | agent unit | `ReviewWorkerTest` | disagreement escalates; model fallback skips; cap/security escalation deferred (D7/D9) | `mvn test` |
| NFR1 | agent unit | `ReviewWorkerTest`, `ReviewTicketProcessorTest` | second pass uses the read-only processor; no write/merge/approve | `mvn test` |
| NFR2 | backend unit | `reviewPass.test.js`, existing redaction tests | secret redaction on capture/storage | `npm test` |
| NFR3 | backend unit | `secondReviewService.test.js` | attempt/event record provider/model/prompt/trigger | `npm test` |
| NFR4 | backend unit | `secondReviewService.test.js` | caps parsed and finite; enforcement deferred (D7) | `npm test` |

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
| 2026-12-11 | `919961c6` | 218 backend suites / 3135 tests; agent 1407 tests; frontend 748/75; lint 0 errors; planning 7 migrated + claims 0/0 | Slice 2: migration 083 adds `ticket_review_pass_events`; `SecondReviewService` owns the trigger decision, aggregate and event timeline; new routes expose decision/aggregate/event write/read. The agent runs the second pass through a separate read-only processor with a different model (or records `provider_unavailable` when a configured provider has no credential), resumes a completed primary/second attempt, applies one terminal side effect, escalates disagreement and hands the blocking pass to fg-32. The second-pass prompt carries a decorrelated focus. Caps (D7), cross-provider credentials (D6), prior-finding context (D8) and security/cap escalation (D9) remain deferred. |
| 2026-12-11 | `0121642a` | 213 backend suites / 3078 tests | Review fix: `ReviewAggregator` now derives `primaryBlocking`/`secondBlocking` from each pass's evidence. The primary gate always applies; `SECOND_REVIEW_MODE=advisory` only suppresses the second pass's blocking findings. Unknown modes throw, and high-risk matching also covers Authorization/Migration/Contract service files. Tests cover primary-only, second-only, both and blocking-mode combinations. |
| 2026-12-11 | `cec25656` | `secondPassRoute.test.js` (5); OpenAPI/client generated | Slice 2a: the decision API loads a completed primary attempt and its findings, applies `SECOND_REVIEW_*`, and returns the trigger plus the resolved pass/fallback. The agent runner is next. |
