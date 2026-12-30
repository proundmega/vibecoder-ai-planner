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
| FR1 | backend unit/route/integration + agent unit | `secondReviewProvider.test.js`, `secondReviewProviderRoute.test.js`, `secondReviewProvider.integration.test.js`, `ReviewWorkerTest`, `ApiServiceHarnessTest` | provider scope/decrypt/no-store; real-DB project scope/audit; unavailable skip detail; credential mapping redacted | `npm test`; `npm run test:integration`; `mvn test` |
| FR2 | backend unit + agent unit | `secondReviewService.test.js`, `ReviewTicketProcessorTest`, `ReviewHarnessClientTest`, `ReviewWorkerTest` | pre-call duration cap; token capture; cost-capped decision no rerun; token/duration aggregate escalation | `npm test`; `mvn test` |
| FR3 | backend unit/route + agent unit | `reviewPass.test.js`, `secondReviewService.test.js`, `fixRequestRoute.test.js`, `ReviewWorkerTest` | security classifier, non-security block, cap escalation, bounded details with both evidence sets | `npm test`; `mvn test` |
| NFR1 | backend + agent regression | `reviewPass.test.js`, `secondReviewService.test.js`, `ReviewWorkerTest` | default-off unchanged; no secret in payloads; existing blocking/fix loop intact | `npm test`; `mvn test` |
| NFR2 | backend + planning | `secondReviewService.test.js`, `fixRequestRoute.test.js`, planning checks | null usage stays null; failed escalation not finalized; 32 KB details bound; matrix/claims green | `npm test`; `node planning/check-planning.js` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author self-check | None. | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | pending | pending | Implementation complete locally; verification and PR evidence pending. |
