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

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `6f765bb5` | Backend 280 suites / 3756 tests + coverage; agent 1706 tests (10 skipped); frontend 93 files / 896 tests + coverage/typecheck/build; contract 42; real-PG integration 1; planning checks 0 warnings; `verify-local.sh` passed | D6/D7/D9 implemented; PR #646 open for review. |
