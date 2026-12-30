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
| `agent/src/main/java/com/vibecode/agent/harness/PromptBuilder.java`, `HarnessTicketProcessor.java` | MODIFY | Clarify-before-implement instructions gated on question-loop availability. |
| `agent/src/main/java/com/vibecode/agent/harness/ReviewPromptBuilder.java` | MODIFY | Opt-in read-only spec-convergence rubric and output guidance. |
| `agent/src/main/java/com/vibecode/agent/harness/ReviewResultParser.java`, `ReviewWorker.java` | MODIFY | Bounded convergence gap metadata in existing finding fields; worker flag, acceptance criteria and request wiring. |
| `agent/src/main/java/com/vibecode/agent/harness/HarnessConfig.java` | MODIFY | Parse/validate `HARNESS_SPEC_CONVERGENCE` boolean default `false`. |
| `agent/src/test/java/com/vibecode/agent/harness/PromptBuilderTest.java` | MODIFY | FR1 clarify enabled/disabled, cap, formatting and skip tests. |
| `agent/src/test/java/com/vibecode/agent/harness/ReviewPromptBuilderTest.java` | MODIFY | FR2 convergence rubric, gap types, source refs, skip-no-requirements tests. |
| `agent/src/test/java/com/vibecode/agent/harness/ReviewResultParserTest.java` | MODIFY | FR2 clean/zero findings, gap round-trip, bounds; NFR1 disabled unchanged. |
| `agent/src/test/java/com/vibecode/agent/harness/HarnessConfigTest.java` | MODIFY | NFR1 flag default/invalid values and question-loop gating. |
| `AGENTS.md`, `agent/README.md`, `agent/.env.example`, `agent/docker-compose.yml` | MODIFY | Document `HARNESS_SPEC_CONVERGENCE` and clarify behavior in harness env docs/wiring. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/PromptBuilderTest.java`, `agent/src/test/java/com/vibecode/agent/harness/QuestionBridgeTest.java` | Clarify section only when loop enabled; max 5; recommendation/rationale; skip when unambiguous; existing question bridge unchanged | `cd agent && mvn -q -Dtest=PromptBuilderTest,QuestionBridgeTest test` |
| FR2 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/ReviewPromptBuilderTest.java`, `agent/src/test/java/com/vibecode/agent/harness/ReviewResultParserTest.java` | Four gap types with source ref/severity; clean adds no findings; no-requirements skip; existing finding round-trip | `cd agent && mvn -q -Dtest=ReviewPromptBuilderTest,ReviewResultParserTest test` |
| NFR1 | Agent regression | `agent/src/test/java/com/vibecode/agent/harness/HarnessConfigTest.java`, `agent/src/test/java/com/vibecode/agent/harness/ReviewWorkerTest.java` | Default-off flag, invalid value rejection, disabled prompt/result unchanged, bounded delimiters/budgets | `cd agent && mvn -q -Dtest=HarnessConfigTest,ReviewWorkerTest,ReviewPromptBuilderTest test` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None | — | — |
| 1 | implementation review (PR #641) | Nit follow-ups: acceptance criteria not fetched; parser gap/source pairing and case-sensitive spec tag; missing contradicts/unrequested parser cases; misplaced Javadoc/03 per-file omissions | Fixed in `063803ff`: worker fetches acceptance criteria with failure fallback, parser requires gap/source together and matches `[spec` case-insensitively, added contradicts/unrequested tests, moved Javadoc and updated 03/README/env docs | Merged in PR #641 (`8d94414a`) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-29 | `ea7c66bf` | `bash scripts/verify-local.sh` passed (agent 1663 tests, 10 skipped; backend/frontend/lint/typecheck/build/planning); targeted prompt/review/config/worker tests passed | PR #641 in review; tests passed |
| 2026-12-29 | `063803ff` | Nit follow-up: `bash scripts/verify-local.sh` passed (agent 1665 tests, 10 skipped; backend/frontend/lint/typecheck/build/planning); targeted review parser/worker tests passed | PR #641 updated; re-review pending |
| 2026-12-30 | `8d94414a` | Merge evidence: PR #641 merged as `8d94414a`; existing verification evidence above retained; no new test run recorded | Merged (PR #641); suite moved to `DONE/` and index labels reconciled |
