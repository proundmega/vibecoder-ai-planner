# 03 — Implementation (fg-166)

> **Owns:** work order, per-file changes, verification matrix, review record,
> results.
> **Not here:** design rationale (`02`), status (`00`).

## Plan

1. Extend the fg-161 prompt builder with an optional bounded/redacted task
   context block and make `HarnessPromptRunner` reusable on an existing live
   session; add task executor judge loop, evidence collection, budget/lease
   handling and processor no-handoff failure codes — verify agent tests.
2. Add the isolated fg-159 QA enqueue seam/evidence/audit to
   `WorkIntegrationService` after successful integration/review handoff and
   add backend unit regressions — verify Jest.
3. Write the fg-166 planning suite and index rows; run matrix, planning, local
   verification and open PR.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/harness/GoalJudgePromptBuilder.java` | MODIFY | Optional bounded, redacted, delimited `taskContext` block; backwards-compatible Request constructor. |
| `agent/src/main/java/com/vibecode/agent/harness/HarnessPromptRunner.java` | MODIFY | `runOnSession` for live-session follow-up reuse without creating a new session. |
| `agent/src/main/java/com/vibecode/agent/harness/WorkTaskHarnessExecutor.java` | MODIFY | Task-boundary judge loop using fg-161 runner/toolless mode, task context/evidence, budget/usage/price override, fail-closed codes, redaction. |
| `agent/src/main/java/com/vibecode/agent/harness/WorkTaskProcessor.java` | MODIFY | Judge failure codes skip handoff/publish (no successful or failed handoff). |
| `backend/src/services/WorkIntegrationService.js` | MODIFY | Injectable QA enqueue seam, PR/head guard, bounded redacted audit/evidence, isolated error handling after integration/review handoff. |
| `backend/src/services/HarnessEventService.js` | MODIFY | Register bounded `work.qa_enqueue_failed` known event type. |
| `agent/src/test/java/com/vibecode/agent/harness/WorkTaskGoalJudgeTest.java` | CREATE | FR1/NFR1 complete/follow-up/max-round/timeout/parse/closed-session/budget/override/disabled/redaction tests. |
| `backend/src/__tests__/workIntegrationService.test.js` | MODIFY | FR2/NFR1 enqueue args, disabled/no-PR no-op, isolated redacted audited error tests. |
| `planning/fg-166-multi-agent-qa-judge/` | CREATE | Full suite 00–03. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Add fg-166 index rows matching 00 status. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/WorkTaskGoalJudgeTest.java`, `agent/src/test/java/com/vibecode/agent/harness/HarnessTicketProcessorTest.java` | Complete judge before close/verify/publish/handoff; incomplete same-session follow-up/re-judge; max-round/timeout/parse/closed-session/budget/override fail closed; disabled path; taskless judge regression | `cd agent && mvn -q test` |
| FR2 | Backend unit | `backend/src/__tests__/workIntegrationService.test.js` | Exact head/PR/branch enqueue args; disabled/no-PR no-op; isolated bounded redacted error + audit; existing integration cases | `cd backend && npx jest --runInBand src/__tests__/workIntegrationService.test.js` |
| NFR1 | Backend + Agent regression | `agent/src/test/java/com/vibecode/agent/harness/WorkTaskGoalJudgeTest.java`, `agent/src/test/java/com/vibecode/agent/harness/WorkTaskHarnessExecutorTest.java`, `agent/src/test/java/com/vibecode/agent/harness/WorkTaskModeTest.java`, `backend/src/__tests__/workIntegrationService.test.js` | No secret in prompt/decisions/events; default-off/taskless unchanged; bounded detail/evidence; existing review/merge/autonomy/QA gates unchanged | `cd agent && mvn -q test` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author self-check | None. | — | — |
| 1 | independent read-only reviewer | QA evidence head must accept the 40/64-hex contract; event listener must unsubscribe on teardown; redact before truncating bounded detail; whitespace/formatting fixes. | Fixed in `4a79cb60`: shared head contract plus tests, listener teardown, redact-before-truncate, whitespace cleanup. | Author re-check passed; targeted agent/backend tests passed. |
| 2 | author self-check (PR #652 non-blocking nit) | Align task executor known-secret redaction with the wider `AgentApp` secret set (lease/enrollment/GitHub/config keys). | Fixed: executor passes its `AgentConfig` into redaction secrets and covers lease/enrollment/GitHub/API/SSH config values plus env keys; regression test added. | Targeted agent tests passed. |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `0f2fdfcf` | `bash scripts/verify-local.sh` passed (backend 293 suites / 3925 tests, frontend 94 files / 908 tests, agent 1783 tests with 10 skipped); `node planning/verify-matrix.js --suite fg-166` 3/3 passed; planning checks and `git diff --check` clean | PR #652 open for review; task judge and integrated QA enqueue implemented with default-off/taskless behavior preserved. |
| 2026-12-30 | `4a79cb60` | Review fixes: backend `workIntegrationService.test.js` 21/21; agent targeted `WorkTaskGoalJudgeTest`/`WorkTaskHarnessExecutorTest`/`WorkTaskModeTest`/`OpenCodeClientTest` 63/63; `git diff --check` clean; planning checks passed | PR #652 review fixes; tests passed |
| 2026-12-30 | `b653df83` | Full agent `mvn -q test`: 1784 tests, 0 failures, 10 skipped; targeted `WorkTaskGoalJudgeTest`/`WorkTaskHarnessExecutorTest`/`WorkTaskModeTest` 32/32; `git diff --check` clean; planning checks passed | PR #652 non-blocking redaction alignment addressed. |
