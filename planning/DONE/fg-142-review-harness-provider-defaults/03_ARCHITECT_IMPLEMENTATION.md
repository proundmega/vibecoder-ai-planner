# 03 — Implementation (fg-142)

## Plan

1. Forward review mode env vars in agent Compose and document them — verify:
   Compose/config tests.
2. Guard reviewer construction for `opencode`/`opencode-go` and add focused
   agent tests — verify: `mvn -Dtest=... test`.
3. Update the fg-140 runbook note and verify a review attempt no longer emits
   legacy 400 spam — verify: agent tests + targeted live smoke.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/docker-compose.yml` | MODIFY | Forward `REVIEW_HARNESS_MODE` and `REVIEW_LEGACY_SHADOW` to supervisor. |
| `agent/.env.example`, `.env.example`, `README.md`, `AGENTS.md` | MODIFY | Document review mode defaults, allowed values and OpenCode guidance. |
| `agent/src/main/java/com/vibecode/agent/AgentApp.java` | MODIFY | Treat OpenCode providers as harness-only; bounded warning when legacy requested; no repeated ticket message path. |
| `agent/src/test/java/com/vibecode/agent/AgentAppReviewModeTest.java` | CREATE | FR2/FR3/NFR1/NFR2 selection, no-legacy-call, no ticket messages, CI client wiring and redaction assertions. |
| `backend/src/__tests__/agentReviewComposeWiring.test.js` | CREATE | FR1/NFR1 Compose defaults/overrides and docs allowed-value assertions. |
| `planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md` | MODIFY | Document `REVIEW_HARNESS_MODE=opencode` for local OpenCode reviewers. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent/config | `backend/src/__tests__/agentReviewComposeWiring.test.js` | Compose forwards mode/shadow vars/defaults/overrides and docs list allowed values | `cd backend && npm test -- agentReviewComposeWiring.test.js` |
| FR2 | Agent | `agent/src/test/java/com/vibecode/agent/AgentAppReviewModeTest.java` | OpenCode provider legacy mode skips legacy reviewer and posts no repeated failures | `cd agent && mvn -q -Dtest=AgentAppReviewModeTest test` |
| FR3 | Agent | `agent/src/test/java/com/vibecode/agent/AgentAppReviewModeTest.java`, `agent/src/test/java/com/vibecode/agent/service/CiClientTest.java` | OpenCode mode builds ReviewWorker with CiClient and bounded CI context | `cd agent && mvn -q -Dtest=AgentAppReviewModeTest,CiClientTest test` |
| NFR1 | Agent/config | `agent/src/test/java/com/vibecode/agent/AgentAppReviewModeTest.java`, `backend/src/__tests__/agentReviewComposeWiring.test.js` | Warning/config output contains no provider key/token and Compose has no literal secrets | `cd agent && mvn -q -Dtest=AgentAppReviewModeTest test` + `cd backend && npm test -- agentReviewComposeWiring.test.js` |
| NFR2 | Agent | existing `ReviewProcessorTest`, `AgentAppReviewModeTest` | Non-OpenCode legacy behavior unchanged | `cd agent && mvn test` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent planning review (PR #584) | 4 blocking: runbook path conflicts, dependency graph gaps, verification matrix gaps, fg-148 FR4 concrete target | Resolved in `649d28d9` and `49512d72`: runbook references moved to DONE, fg-145 dependencies added, matrix/compiled test paths and concrete fixture writer target fixed | Re-reviewed and merged |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-17 | `e3ee4c49` | Agent full `mvn -B test` 1622 tests passed (10 skipped Docker integration); Compose/docs wiring test 3 passed; backend `npm test` 239 suites / 3371 tests passed; lint 0 errors; planning checks clean | PR #587 in review; tests passed |
| 2026-12-30 | `05b779e6` | Merge evidence: PR #587 merged as `05b779e6`; existing verification evidence above retained; no new test run recorded | Merged (PR #587); suite moved to `DONE/` and index labels reconciled |
