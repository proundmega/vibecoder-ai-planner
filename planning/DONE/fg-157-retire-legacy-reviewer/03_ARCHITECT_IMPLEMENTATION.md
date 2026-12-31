# 03 — Implementation (fg-157)

## Plan

1. **Parity proof** — add provider-mapping/config/permission tests for the
   OpenCode harness reviewer across `claude`/`anthropic`, `openai`, `opencode`,
   `opencode-go` and generic custom-base providers; keep legacy code untouched
   until this passes — verify: agent tests and full `mvn test`.
2. **Single reviewer path** — remove `ReviewMode`, `ReviewProcessor`, shadow
   loop and direct provider clients; make `AgentApp` construct only
   `ReviewWorker` (and `SpecReviewWorker`) for reviewer runtimes — verify:
   adapted `AgentApp` review/refresh/wiring/merger tests plus full `mvn test`.
3. **Config/docs cleanup** — remove both env flags from Compose/env/docs/live
   runbooks (including `fg-140`); add an agent stale-env startup test; add a
   backend regression test that retired reviewer names stay absent — verify:
   backend Compose/cleanup tests and planning checks.
4. **Evidence** — run full suites and a disposable review smoke proving
   comment-only review → `human_approval` (never direct `done`); record results
   and close the shared deferred items.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/AgentApp.java` | MODIFY | Remove `ReviewMode`/shadow/legacy processor; always wire `ReviewWorker` for reviewer runtimes. |
| `agent/src/main/java/com/vibecode/agent/harness/ReviewPromptBuilder.java`, `agent/src/main/java/com/vibecode/agent/harness/ReviewWorker.java` | MODIFY | Restore the fg-51 FR9 requirement traceability gap report in the harness review prompt (fetch via `ApiService.getTraceability`; escaped/bounded untrusted block; preserve across the second pass; failed fetch is non-blocking). |
| `agent/src/main/java/com/vibecode/agent/harness/ReviewMode.java`, `agent/src/main/java/com/vibecode/agent/service/ReviewProcessor.java`, `agent/src/main/java/com/vibecode/agent/service/{AiProvider,ClaudeProvider,OpenAiProvider,OpenAiCompatibleProvider}.java` | DELETE | Remove legacy direct-API reviewer stack after confirming no production callers. |
| `agent/src/main/java/com/vibecode/agent/harness/OpenCodeConfigWriter.java`, `agent/src/test/java/com/vibecode/agent/harness/OpenCodeConfigWriterTest.java` | MODIFY | Retain/expand provider mapping and custom-base coverage for the harness review path. |
| `agent/src/test/java/com/vibecode/agent/harness/ProviderReviewParityTest.java` | CREATE | Provider parity, permission, CI context and redaction tests (FR3/NFR1). |
| `agent/src/test/java/com/vibecode/agent/config/AgentConfigTest.java` | MODIFY | Child-JVM startup probe constructs `AgentApp` as a reviewer with both removed env vars set and proves only the harness reviewer path is built (FR1/A4). |
| `agent/src/test/java/com/vibecode/agent/StaleReviewEnvAgentProbe.java` | CREATE | Typed reviewer `AgentApp` probe used by the stale-env startup test. |
| `agent/src/test/java/com/vibecode/agent/harness/ReviewContextTest.java` | CREATE | fg-51 FR9 harness review prompt coverage for counts, requirement rows, missing snapshot, hostile tags and report bounds. |
| `agent/src/test/java/com/vibecode/agent/AgentAppReviewModeTest.java`, `AgentAppWiringTest.java`, `AgentAppReviewRefreshTest.java`, `AgentAppMergerTest.java` | MODIFY | Adapt tests to the single harness reviewer; assert no legacy processor/shadow/status-to-done path. |
| `agent/src/test/java/com/vibecode/agent/harness/ReviewModeTest.java`, `agent/src/test/java/com/vibecode/agent/service/ReviewProcessorTest.java`, `ReviewContextTest.java`, `ClaudeProviderTest.java` | DELETE (or rewrite equivalent harness tests) | Remove tests of deleted classes; preserve any useful review-context assertions under the harness where applicable. |
| `agent/docker-compose.yml`, `.env.example`, `agent/.env.example`, `README.md`, `AGENTS.md`, `agent/README.md`, `planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md` | MODIFY | Remove `REVIEW_HARNESS_MODE`/`REVIEW_LEGACY_SHADOW` and document the single reviewer path. |
| `backend/src/__tests__/agentReviewComposeWiring.test.js`, `backend/src/__tests__/retiredReviewerConfig.test.js` | MODIFY/CREATE | Assert flags/env entries absent and live docs/config describe harness-only review. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend + Agent | `backend/src/__tests__/agentReviewComposeWiring.test.js`, `backend/src/__tests__/retiredReviewerConfig.test.js`, `agent/src/test/java/com/vibecode/agent/config/AgentConfigTest.java` | Compose/env/live docs have no reviewer mode/shadow flags; stale env values ignored at startup | `cd backend && npm test -- agentReviewComposeWiring.test.js retiredReviewerConfig.test.js` `cd agent && mvn -B -ntp test` |
| FR2 | Agent | `agent/src/test/java/com/vibecode/agent/AgentAppWiringTest.java`, `agent/src/test/java/com/vibecode/agent/AgentAppReviewRefreshTest.java`, `agent/src/test/java/com/vibecode/agent/AgentAppMergerTest.java` | Reviewer runtime builds only `ReviewWorker`/`SpecReviewWorker`; no legacy processor/shadow/status-to-done path | `cd agent && mvn -B -ntp test` |
| FR3 | Agent | `agent/src/test/java/com/vibecode/agent/harness/OpenCodeConfigWriterTest.java`, `agent/src/test/java/com/vibecode/agent/harness/ProviderReviewParityTest.java`, `agent/src/test/java/com/vibecode/agent/harness/ReviewWorkerTest.java` | Provider mappings, base URLs, read-only permissions, CI context and secret redaction across all provider types | `cd agent && mvn -B -ntp test` |
| NFR1 | Agent + backend | `agent/src/test/java/com/vibecode/agent/harness/ProviderReviewParityTest.java`, `agent/src/test/java/com/vibecode/agent/harness/ReviewContextTest.java`, `backend/src/__tests__/agentNodes.test.js`, `backend/src/__tests__/agentRoleEnforcement.test.js` | Role/project grants, comment-only publish, temp key file permissions, redaction and bounded/escaped traceability context unchanged | `cd agent && mvn -B -ntp test` `cd backend && npm test -- agentNodes.test.js agentRoleEnforcement.test.js` |
| NFR2 | Cross-layer | `backend/src/__tests__/retiredReviewerConfig.test.js`, full suites | No API/DB/frontend change; full agent/backend tests, lint/typecheck/build and planning checks pass; revertible diff | `bash scripts/verify-local.sh` `cd agent && mvn -B -ntp test` `cd backend && npm test -- --runInBand` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent planning review | 4 blocking: stale-env startup unverified; dependent registers unlinked; incomplete per-file plan/path errors; matrix rejected (disallowed `-Dtest`, bare paths, missing FR3 parity mapping) | Fixed in planning docs: added `AgentConfigTest` FR1/A4 coverage; linked fg-31 D4, fg-138 D3 and fg-113 D3; listed all affected tests and corrected paths including fg-140 runbook; allowlisted Maven/backend commands and full paths with `ProviderReviewParityTest` under FR3/NFR1 | Merged in PR #616 (`a214872c`) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-25 | `0de509c9` + review fixes | Agent `mvn -B -ntp test` 1623 tests (0 failures, 10 skipped); backend full suite 266 suites; frontend 89 files / 851 tests; `verify-matrix --suite fg-157 --dry-run` 0 preflight errors; planning/templates/claims/hygiene clean | PR #616 in review; tests passed |
| 2026-12-30 | `a214872c` | Merge evidence: PR #616 merged as `a214872c`; existing verification evidence above retained; no new test run recorded | Merged (PR #616); suite moved to `DONE/` and index labels reconciled |
