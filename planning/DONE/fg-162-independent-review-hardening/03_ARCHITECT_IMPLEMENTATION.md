# 03 — Implementation (fg-162)

> **Owns:** work order, per-file changes, verification matrix, results.
> **Not here:** design rationale (`02`), signatures (`04`), status (`00`).

## Plan

1. D6 backend provider resolver/route + agent credential mapping and unavailable
   reasons/redaction tests.
2. D7 token usage capture, duration precheck, attempt usage fields, cost-capped
   decision/aggregation + tests.
3. D9 security/cap escalation classification, worker details, bounded
   `/fix/escalate` details + tests.
4. Regenerate OpenAPI/client, run local verification, update fg-47 register and
   indexes, open PR, record results.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/SecondReviewProviderService.js` | CREATE | Project/reviewer-scoped provider resolve, decrypt, audit without secret |
| `backend/src/services/SecondReviewService.js` | MODIFY | `providerConfig`, cost-capped decision guard, aggregate cap escalation/reason |
| `backend/src/services/ReviewAggregator.js` | MODIFY | Security classifier, richer both-pass evidence, escalation reasons/capReason |
| `backend/src/api/review.js` | MODIFY | Provider-config route, bounded escalation details, additive decision fields |
| `backend/src/validators/reviewAttempt.js` | MODIFY | Provider-config schema |
| `agent/.../ReviewHarnessClient.java` | MODIFY | Token usage collector and `usage()` |
| `agent/.../ReviewTicketProcessor.java` | MODIFY | Job duration cap precheck, usage in Outcome |
| `agent/.../ReviewWorker.java` | MODIFY | Cross-provider config runner, cap/security/cap escalation details |
| `agent/.../ApiService.java` | MODIFY | Provider-config client/error code, escalation details overload |
| Backend tests | CREATE/MODIFY | `secondReviewProvider.test.js`, `secondReviewProviderRoute.test.js`, `secondReviewProvider.integration.test.js`, reviewPass/service/fix route |
| Agent tests | MODIFY | ReviewWorker, ReviewHarnessClient, ReviewTicketProcessor, ApiServiceHarness |
| Planning/index docs | MODIFY | `fg-162`, `fg-47` register note, `PENDING.txt`, `HARNESS_ROADMAP.md` |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | backend unit/route/integration + agent unit | `backend/src/__tests__/secondReviewProvider.test.js`, `backend/src/__tests__/secondReviewProviderRoute.test.js`, `backend/src/__tests__/integration/secondReviewProvider.integration.test.js`, `agent/src/test/java/com/vibecode/agent/harness/ReviewWorkerTest.java`, `agent/src/test/java/com/vibecode/agent/service/ApiServiceHarnessTest.java` | provider scope/decrypt/no-store; real-DB project scope/audit; unavailable skip detail; credential mapping redacted | `cd backend && npm test -- --runInBand src/__tests__/secondReviewProvider.test.js src/__tests__/secondReviewProviderRoute.test.js`; `cd agent && mvn test` |
| FR2 | backend unit + agent unit | `backend/src/__tests__/secondReviewService.test.js`, `agent/src/test/java/com/vibecode/agent/harness/ReviewTicketProcessorTest.java`, `agent/src/test/java/com/vibecode/agent/harness/ReviewHarnessClientTest.java`, `agent/src/test/java/com/vibecode/agent/harness/ReviewWorkerTest.java` | pre-call duration cap; token capture; cost-capped decision no rerun; token/duration aggregate escalation | `cd backend && npm test -- --runInBand src/__tests__/secondReviewService.test.js`; `cd agent && mvn test` |
| FR3 | backend unit/route + agent unit | `backend/src/__tests__/reviewPass.test.js`, `backend/src/__tests__/secondReviewService.test.js`, `backend/src/__tests__/fixRequestRoute.test.js`, `agent/src/test/java/com/vibecode/agent/harness/ReviewWorkerTest.java` | security classifier, non-security block, cap escalation, bounded details with both evidence sets | `cd backend && npm test -- --runInBand src/__tests__/reviewPass.test.js src/__tests__/secondReviewService.test.js src/__tests__/fixRequestRoute.test.js`; `cd agent && mvn test` |
| NFR1 | backend + agent regression | `backend/src/__tests__/reviewPass.test.js`, `backend/src/__tests__/secondReviewService.test.js`, `agent/src/test/java/com/vibecode/agent/harness/ReviewWorkerTest.java` | default-off unchanged; no secret in payloads; existing blocking/fix loop intact | `cd backend && npm test -- --runInBand src/__tests__/reviewPass.test.js src/__tests__/secondReviewService.test.js`; `cd agent && mvn test` |
| NFR2 | backend + agent + planning | `backend/src/__tests__/fixRequestRoute.test.js`, `agent/src/test/java/com/vibecode/agent/harness/ReviewHarnessClientTest.java`, `agent/src/test/java/com/vibecode/agent/harness/ReviewWorkerTest.java` | null usage stays null; failed escalation not finalized; 32 KB details bound; matrix/claims green | `cd backend && npm test -- --runInBand src/__tests__/fixRequestRoute.test.js`; `node planning/check-planning.js` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author self-check | None. | — | — |
| 1 | external review | B1: `providerConfig` decrypted/returned the second-provider credential while `SECOND_REVIEW_MODE=off` or the pass was not selected (`resolvePass` never checked mode/trigger). B2: a locally capped second pass bypassed cap handling when publish/completion failed, falling back to the primary verdict or retrying the provider. | `ee508157`: `resolvePass` reports `mode`/`trigger`/`enabled`; `providerConfig` requires an active mode/trigger and a previously selected, non-finalized pass before decrypting (409 `SECOND_REVIEW_DISABLED`/`SECOND_REVIEW_NOT_SELECTED`); turning the feature off after a capped attempt keeps `mode_off`; `ReviewWorker` enforces the local cap before any publish/completion side effect, fails the attempt with `cost_capped:<reason>` so a retry cannot re-invoke the provider, and escalates in advisory and blocking modes; escalation file paths are bounded and findings trimmed under the 32 KB route limit. Regression tests added for all findings. | re-review found 1 new blocking + 1 nit |
| 2 | external review of `972978c3` | B1: the “selected pass” gate was forgeable — reviewer agents could POST `review/pass-events` with `event: 'selected'` and unlock provider-config without a backend decision. Nit: escalation size was measured in UTF-16 chars, not UTF-8 bytes, so multibyte payloads could exceed 32 KB. | `98e524dd`: removed `selected` from the agent pass-events validator and reject it in `SecondReviewService.recordEvent` with 403 `PASS_EVENT_FORBIDDEN` (only backend `decide()` inserts selected); `boundEscalationDetails` measures UTF-8 bytes and trims findings under the route limit. Regression tests added for the forged-event attempt (service + route) and multibyte escalation details. | Merged in PR #646 (`33b903e5`) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `6f765bb5` | Backend 280 suites / 3756 tests + coverage; agent 1706 tests (10 skipped); frontend 93 files / 896 tests + coverage/typecheck/build; contract 42; real-PG integration 1; planning checks 0 warnings; `verify-local.sh` passed | D6/D7/D9 implemented; PR #646 open for review. |
| 2026-12-30 | `ee508157` | Backend second-review/pass/route suites 6 suites / 93 tests; agent full suite 1709 tests (0 failures, 10 skipped); ESLint clean; planning checks clean | Review fixes for B1/B2 and bounded escalation details; PR #646 updated. |
| 2026-12-30 | `98e524dd` | Backend full suite 280 suites / 3764 tests; agent full suite 1709 tests (0 failures, 10 skipped); ESLint clean; planning checks clean | Review round 2 fixes: non-forgeable `selected` pass event and UTF-8 byte-bounded escalation details; PR #646 updated. |
| 2026-12-30 | `33b903e5` | Merge evidence: PR #646 merged as `33b903e5`; existing verification evidence above retained; no new test run recorded | Merged (PR #646); suite moved to `DONE/` and index labels reconciled |
