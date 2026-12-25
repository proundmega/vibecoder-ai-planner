# 03 — Implementation (fg-157)

## Plan

1. **Parity proof** — add provider-mapping/config/permission tests for the
   OpenCode harness reviewer across `claude`/`anthropic`, `openai`, `opencode`,
   `opencode-go` and generic custom-base providers; keep legacy code untouched
   until this passes — verify: agent focused tests and `mvn test`.
2. **Single reviewer path** — remove `ReviewMode`, `ReviewProcessor`, shadow
   loop and direct provider clients; make `AgentApp` construct only
   `ReviewWorker` (and `SpecReviewWorker`) for reviewer runtimes — verify:
   `AgentApp` review/refresh/wiring tests plus full `mvn test`.
3. **Config/docs cleanup** — remove both env flags from Compose/env/docs/live
   runbooks; update `README.md`, `AGENTS.md`, `agent/README.md`, and add a
   regression test that retired reviewer names stay absent — verify: backend
   review wiring/cleanup tests and planning checks.
4. **Evidence** — run full suites and a disposable review smoke proving
   comment-only review → `human_approval` (never direct `done`); record results
   and close the shared deferred items.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/AgentApp.java` | MODIFY | Remove `ReviewMode`/shadow/legacy processor; always wire `ReviewWorker` for reviewer runtimes. |
| `agent/src/main/java/com/vibecode/agent/harness/ReviewMode.java`, `agent/src/main/java/com/vibecode/agent/service/ReviewProcessor.java`, direct provider clients (`AiProvider`, `ClaudeProvider`, `OpenAiProvider`, `OpenAiCompatibleProvider`) | DELETE | Remove legacy direct-API reviewer stack after confirming no production callers. |
| `agent/src/main/java/com/vibecode/agent/harness/OpenCodeConfigWriter.java`, `agent/src/test/java/com/vibecode/agent/...` | MODIFY/CREATE | Add/retain provider parity tests and update review-mode tests. |
| `agent/docker-compose.yml`, `.env.example`, `agent/.env.example`, `README.md`, `AGENTS.md`, `agent/README.md` | MODIFY | Remove `REVIEW_HARNESS_MODE`/`REVIEW_LEGACY_SHADOW` and document the single reviewer path. |
| `backend/src/__tests__/agentReviewComposeWiring.test.js`, `backend/src/__tests__/retiredReviewerConfig.test.js` | MODIFY/CREATE | Assert flags/env entries absent and current docs/config describe harness-only review. |
| `agent/src/test/java/com/vibecode/agent/AgentAppReviewModeTest.java`, `AgentAppWiringTest.java`, `AgentAppReviewRefreshTest.java`, `ReviewModeTest.java`, `ReviewProcessorTest.java` | DELETE/MODIFY | Remove tests of retired classes; adapt shared review tests to `ReviewWorker`. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend/static | `backend/src/__tests__/agentReviewComposeWiring.test.js`, `backend/src/__tests__/retiredReviewerConfig.test.js` | Compose/env/live docs have no reviewer mode/shadow flags; stale env values ignored at startup | `cd backend && npm test -- agentReviewComposeWiring.test.js retiredReviewerConfig.test.js` |
| FR2 | Agent | `agent/src/test/java/com/vibecode/agent/AgentAppWiringTest.java`, `AgentAppReviewRefreshTest.java` | Reviewer runtime builds only `ReviewWorker`/`SpecReviewWorker`; no legacy processor/shadow/status-to-done path | `cd agent && mvn -B -ntp -Dtest=AgentAppWiringTest,AgentAppReviewRefreshTest test` |
| FR3 | Agent | `agent/src/test/java/com/vibecode/agent/harness/OpenCodeConfigWriterTest.java`, `ReviewWorker*Test.java` | Provider mappings, base URLs, read-only permissions, CI context and secret redaction across all provider types | `cd agent && mvn -B -ntp test` |
| NFR1 | Agent/backend | `agent/src/test/java/com/vibecode/agent/harness/ProviderReviewParityTest.java`, `backend/src/__tests__/agentNodes.test.js`, `backend/src/__tests__/agentRoleEnforcement.test.js` | Role/project grants, comment-only publish, temp key file permissions and redaction unchanged | `cd agent && mvn -B -ntp test` + `cd backend && npm test -- agentNodes.test.js agentRoleEnforcement.test.js` |
| NFR2 | Cross-layer | `backend/src/__tests__/retiredReviewerConfig.test.js`, full suites | No API/DB/frontend change; full agent/backend tests, lint/typecheck/build and planning checks pass; revertible diff | `bash scripts/verify-local.sh` + `cd agent && mvn -B -ntp test` + `cd backend && npm test -- --runInBand` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | pending review | none | n/a | n/a |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | Planning only; implementation not started |
