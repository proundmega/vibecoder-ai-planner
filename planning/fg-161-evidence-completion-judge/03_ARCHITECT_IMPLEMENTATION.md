# 03 — Implementation (fg-161)

## Plan

1. Add validated judge config (`HARNESS_GOAL_JUDGE`, max rounds, model override)
   and build a bounded evidence transcript from the worker run (redacted,
   untrusted delimiters, strict size cap) — verify: config/prompt tests.
2. Add a strict judge verdict parser (`complete`, `score`, `missing`) and a
   separate no-tools read-only judge session using the existing harness client —
   verify: parser/judge runner tests.
3. Integrate at run finish after verification: complete -> normal publish;
   incomplete -> bounded follow-up loop then fail without publish; track judge
   usage/budget and keep disabled behavior unchanged — verify: processor tests.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/harness/GoalJudgeConfig.java` | CREATE | Parse/validate opt-in flag, max rounds (1–5, default 2) and model override. |
| `agent/src/main/java/com/vibecode/agent/harness/GoalJudgePromptBuilder.java` | CREATE | Bounded, delimited, redacted evidence prompt for the judge. |
| `agent/src/main/java/com/vibecode/agent/harness/GoalVerdictParser.java` | CREATE | Strict JSON verdict schema; conservative incomplete on error. |
| `agent/src/main/java/com/vibecode/agent/harness/GoalJudgeRunner.java` | CREATE | Separate read-only/no-tools judge session via existing harness client. |
| `agent/src/main/java/com/vibecode/agent/harness/HarnessTicketProcessor.java` | MODIFY | Run judge after verification; bounded follow-up loop/fail closed; usage tracking. |
| `agent/src/main/java/com/vibecode/agent/harness/HarnessConfig.java` | MODIFY | Wire judge config/env. |
| `agent/src/test/java/com/vibecode/agent/harness/GoalJudgePromptBuilderTest.java`, `GoalVerdictParserTest.java`, `GoalJudgeRunnerTest.java` | CREATE | FR1/NFR1 prompt cap/redaction/schema/parse failure tests. |
| `agent/src/test/java/com/vibecode/agent/harness/HarnessTicketProcessorTest.java`, `HarnessConfigTest.java` | MODIFY | FR2/NFR1 loop, caps, no-publish, budget, disabled-path tests. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/GoalJudgePromptBuilderTest.java`, `GoalVerdictParserTest.java`, `HarnessConfigTest.java` | Defaults/bounds/override; transcript caps/redaction/delimiters; strict verdict parse and conservative failure | `cd agent && mvn -q -Dtest=GoalJudgePromptBuilderTest,GoalVerdictParserTest,HarnessConfigTest test` |
| FR2 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/GoalJudgeRunnerTest.java`, `HarnessTicketProcessorTest.java` | Complete publish, incomplete follow-up/max-round fail, verification skip, timeout/parse failure, budget breach, usage, disabled unchanged | `cd agent && mvn -q -Dtest=GoalJudgeRunnerTest,HarnessTicketProcessorTest test` |
| NFR1 | Agent regression | `agent/src/test/java/com/vibecode/agent/harness/HarnessTicketProcessorTest.java`, `HarnessPrivacyPipelineTest.java` | At-most-N judge calls, prompt size cap, no secret leak, disabled-path regression | `cd agent && mvn -q -Dtest=HarnessTicketProcessorTest,HarnessPrivacyPipelineTest test` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | pending | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | Not run | — |
