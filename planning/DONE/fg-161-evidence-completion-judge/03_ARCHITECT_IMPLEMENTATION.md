# 03 — Implementation (fg-161)

## Plan

1. Add validated judge config (`HARNESS_GOAL_JUDGE`, max rounds, model override)
   and bounded evidence prompt (redacted, delimited, size-capped) — verify: config/prompt tests.
2. Add strict verdict parser and `OpenCodeConfigWriter` tool-less judge mode
   denying every tool (read/grep/glob/todowrite/bash/sandbox/question/task/etc.)
   plus judge runner — verify: parser/config-writer/runner tests.
3. Integrate inside the live prompt phase before close/verify/publish: complete
   -> normal verification + publish; incomplete -> bounded follow-up to the same
   open session and re-verification; cap/closed-session fails without publish — verify: processor tests.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/harness/GoalJudgeConfig.java` | CREATE | Parse/validate opt-in flag, max rounds (1–5, default 2) and model override (same configured provider only; other providers rejected by config writer). |
| `agent/src/main/java/com/vibecode/agent/harness/GoalJudgePromptBuilder.java` | CREATE | Bounded, delimited, redacted evidence prompt for the judge. |
| `agent/src/main/java/com/vibecode/agent/harness/GoalVerdictParser.java` | CREATE | Strict JSON verdict schema; conservative incomplete on error. |
| `agent/src/main/java/com/vibecode/agent/harness/GoalJudgeRunner.java` | CREATE | Tool-less judge session via existing harness client; bounded judge maxDuration/question-loop-free config, usage attribution/caps and close hook. |
| `agent/src/main/java/com/vibecode/agent/harness/OpenCodeConfigWriter.java` | MODIFY | Explicit judge/no-tools config mode with legacy wildcard deny and V2 `permissions` catch-all denying every tool; review mode untouched. |
| `agent/src/main/java/com/vibecode/agent/harness/HarnessTicketProcessor.java` | MODIFY | Run judge before harness close/sandbox destroy; live-session follow-up loop; Judge model pricing override/restore; close active judge on budget breach; final supervisor verification; fail closed; usage. |
| `agent/src/main/java/com/vibecode/agent/harness/HarnessConfig.java` | MODIFY | Wire judge config/env. |
| `agent/src/main/java/com/vibecode/agent/harness/OpenCodeClient.java` | MODIFY | Explicit `Mode` constructor support (skip tool files in judge mode) and preserve V2 tool output/error in normalized events for judge evidence. |
| `agent/src/main/java/com/vibecode/agent/harness/HarnessPromptRunner.java` | MODIFY | Observer overload so judge events feed budget/usage tracking while running the live prompt turn. |
| `agent/src/test/java/com/vibecode/agent/harness/GoalJudgePromptBuilderTest.java`, `GoalVerdictParserTest.java`, `GoalJudgeRunnerTest.java` | CREATE | FR1/NFR1 prompt cap/redaction/schema/parse failure tests; blocking prompt timeout bound and question-loop isolation. |
| `agent/src/test/java/com/vibecode/agent/harness/OpenCodeConfigWriterTest.java`, `OpenCodeClientTest.java`, `HarnessTicketProcessorTest.java`, `HarnessConfigTest.java` | MODIFY | FR1/NFR1 catch-all all-tools-denied judge config and V2 tool output/error evidence; FR2 loop order/live session/re-verification/no-publish/caps/judge-model pricing/budget-close/usage/disabled tests. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/GoalJudgePromptBuilderTest.java`, `GoalVerdictParserTest.java`, `OpenCodeConfigWriterTest.java`, `HarnessConfigTest.java` | Defaults/bounds/override; tool-less judge config denies all tools; caps/redaction/delimiters; strict verdict parse and conservative failure | `cd agent && mvn -q -Dtest=GoalJudgePromptBuilderTest,GoalVerdictParserTest,OpenCodeConfigWriterTest,HarnessConfigTest test` |
| FR2 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/GoalJudgeRunnerTest.java`, `HarnessTicketProcessorTest.java` | Judge before close; complete -> verify/publish; incomplete live follow-up -> re-verify; max-round/closed-session/timeout fail without publish; budget/usage/disabled | `cd agent && mvn -q -Dtest=GoalJudgeRunnerTest,HarnessTicketProcessorTest test` |
| NFR1 | Agent regression | `agent/src/test/java/com/vibecode/agent/harness/OpenCodeConfigWriterTest.java`, `HarnessTicketProcessorTest.java`, `HarnessPrivacyPipelineTest.java` | At-most-N judge calls, all tools denied, prompt size cap, no secret leak, disabled-path regression | `cd agent && mvn -q -Dtest=OpenCodeConfigWriterTest,HarnessTicketProcessorTest,HarnessPrivacyPipelineTest test` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None | — | — |
| 1 | planning review (PR #637) | 2 blocking: no-tools judge unsupported by `OpenCodeConfigWriter`; post-verification follow-up could target closed session and bypass verification | Added explicit all-tools-denied judge config mode/tests and moved judge loop before close/destroy with live-session follow-up and final supervisor verification | Merged in PR #642 (`5b13189e`) |
| 2 | implementation review (PR #642) | 3 blocking: judge timeout did not bound the blocking prompt call / judge client not closed on budget breach; judge model override priced at worker rate; JUDGE config only enumerated tool denies without catch-all | Bounded judge config to terminalTimeout with question loop disabled; tracked/closed active judge on budget breach; apply/restore judge model price around judge turns; add wildcard legacy deny + V2 `permissions` catch-all and regression tests for each; preserve V2 tool output/error in judge evidence and fix stale docs/table | Fixed in `fefbd764`/`10c5591b`; merged in PR #642 (`5b13189e`) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-29 | `4f48ae07` | `bash scripts/verify-local.sh` passed (agent 1687 tests, 10 skipped; backend/frontend/lint/typecheck/build/planning); targeted prompt/verdict/runner/config-writer/processor tests passed | PR #642 in review; tests passed |
| 2026-12-29 | `fefbd764` | `bash scripts/verify-local.sh` passed (agent 1690 tests, 10 skipped; backend/frontend/lint/typecheck/build/planning); targeted judge/config-writer/client/processor tests passed including blocking-timeout, judge-model cost breach, budget-close during judge and catch-all config | PR #642 review fixes; tests passed |
| 2026-12-29 | `10c5591b` | `bash scripts/verify-local.sh` passed (agent 1691 tests, 10 skipped; backend/frontend/lint/typecheck/build/planning); `GoalJudgePromptBuilderTest` nonce guard and planning checks passed | PR #642 nit fixes; tests passed |
| 2026-12-30 | `5b13189e` | Merge evidence: PR #642 merged as `5b13189e`; existing verification evidence above retained; no new test run recorded | Merged (PR #642); suite moved to `DONE/` and index labels reconciled |
