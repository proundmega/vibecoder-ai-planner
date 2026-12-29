# 03 — Implementation (fg-158)

## Plan

1. Add the opt-in clarify section to the worker prompt using the existing
   question loop: max 5 targeted questions, recommended answer and rationale,
   skip when disabled or unambiguous — verify: prompt/question unit tests.
2. Add the opt-in spec-convergence section to the reviewer prompt and result
   rendering: `missing`/`partial`/`contradicts`/`unrequested` gaps with source
   ref and severity; clean adds nothing; skip when no requirements — verify:
   review prompt/parser/worker tests.
3. Parse and validate `HARNESS_SPEC_CONVERGENCE` (default `false`), document it
   with the question-loop env docs and prove disabled prompts/results unchanged
   — verify: config tests and existing agent suites.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/harness/PromptBuilder.java` | MODIFY | Clarify-before-implement instructions gated on question-loop availability. |
| `agent/src/main/java/com/vibecode/agent/harness/ReviewPromptBuilder.java` | MODIFY | Opt-in read-only spec-convergence rubric and output guidance. |
| `agent/src/main/java/com/vibecode/agent/harness/ReviewResultParser.java` | MODIFY | Keep convergence gap metadata bounded and carried in existing finding fields. |
| `agent/src/main/java/com/vibecode/agent/harness/HarnessConfig.java` | MODIFY | Parse/validate `HARNESS_SPEC_CONVERGENCE` boolean default `false`. |
| `agent/src/test/java/com/vibecode/agent/harness/PromptBuilderTest.java` | MODIFY | FR1 clarify enabled/disabled, cap, formatting and skip tests. |
| `agent/src/test/java/com/vibecode/agent/harness/ReviewPromptBuilderTest.java` | MODIFY | FR2 convergence rubric, gap types, source refs, skip-no-requirements tests. |
| `agent/src/test/java/com/vibecode/agent/harness/ReviewResultParserTest.java` | MODIFY | FR2 clean/zero findings, gap round-trip, bounds; NFR1 disabled unchanged. |
| `agent/src/test/java/com/vibecode/agent/harness/HarnessConfigTest.java` | MODIFY | NFR1 flag default/invalid values and question-loop gating. |
| `AGENTS.md` | MODIFY | Document `HARNESS_SPEC_CONVERGENCE` and clarify behavior in harness env list. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/PromptBuilderTest.java`, `agent/src/test/java/com/vibecode/agent/harness/QuestionBridgeTest.java` | Clarify section only when loop enabled; max 5; recommendation/rationale; skip when unambiguous; existing question bridge unchanged | `cd agent && mvn -q -Dtest=PromptBuilderTest,QuestionBridgeTest test` |
| FR2 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/ReviewPromptBuilderTest.java`, `agent/src/test/java/com/vibecode/agent/harness/ReviewResultParserTest.java` | Four gap types with source ref/severity; clean adds no findings; no-requirements skip; existing finding round-trip | `cd agent && mvn -q -Dtest=ReviewPromptBuilderTest,ReviewResultParserTest test` |
| NFR1 | Agent regression | `agent/src/test/java/com/vibecode/agent/harness/HarnessConfigTest.java`, `agent/src/test/java/com/vibecode/agent/harness/ReviewWorkerTest.java` | Default-off flag, invalid value rejection, disabled prompt/result unchanged, bounded delimiters/budgets | `cd agent && mvn -q -Dtest=HarnessConfigTest,ReviewWorkerTest,ReviewPromptBuilderTest test` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | pending | — | — |
| 1 | implementation review (PR #641) | pending | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-29 | `ea7c66bf` | `bash scripts/verify-local.sh` passed (agent 1663 tests, 10 skipped; backend/frontend/lint/typecheck/build/planning); targeted prompt/review/config/worker tests passed | PR #641 in review; tests passed |
