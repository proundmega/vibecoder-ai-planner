# 03 — Implementation (fg-174)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Shared collector** — add `GoalJudgeEvidenceCollector` owning bounded
   redacted evidence state (`observe`/`reset`/`snapshot`), call-id dedupe/cap,
   and normalized parsing helpers with an injected redactor; add focused unit
   tests — verify: `cd agent && mvn -B -q -Dtest=GoalJudgeEvidenceCollectorTest test`.
2. **Processor refactor** — replace duplicated fields/locks/helpers in
   `WorkTaskHarnessExecutor` and `HarnessTicketProcessor` with the shared
   collector (ticket processor injects `this::redactWithProvider`; task
   monitor injects `redactor::redact`); add boundary-redaction regressions —
   verify: `cd agent && mvn -B -q -Dtest=WorkTaskGoalJudgeTest,HarnessTicketProcessorTest test`.
3. **Docs, checks, PR** — write the fg-174 planning suite and index rows, run
   targeted + full agent tests, matrix and planning checks, commit/push and
   open the stacked PR — verify: `cd agent && mvn -B test`, `node planning/verify-matrix.js --suite fg-174`.

## Design notes

- One collector instance owns the lock, `completionClaim`, the two bounded
  lists and the `LinkedHashSet` of recorded call ids. `snapshot()` returns an
  immutable record so callers cannot observe torn state.
- Redaction is a `Function<String,String>` applied before every bound:
  `toolOutputSnippet` redacts raw text before whitespace compaction and the
  400-char bound; `toolEvidenceSummary` redacts each field and the assembled
  summary before the 500-char bound; `recordCompletionClaim` redacts before the
  8,000-char tail. This closes the taskless processor's truncate-then-redact
  boundary leak.
- Parsing helpers stay stateless (`toolStatus`, `toolEvidenceSummary`,
  `toolOutputSnippet`, `assistantEvidenceText`) so they can be unit-tested
  across payload shape variants without a harness event stream.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/harness/GoalJudgeEvidenceCollector.java` | CREATE | Shared thread-safe, bounded, redacting judge evidence collector and parsing helpers. |
| `agent/src/main/java/com/vibecode/agent/harness/WorkTaskHarnessExecutor.java` | MODIFY | Task monitor delegates evidence to shared collector; remove duplicated fields/helpers. |
| `agent/src/main/java/com/vibecode/agent/harness/HarnessTicketProcessor.java` | MODIFY | Processor delegates evidence to shared collector with `this::redactWithProvider`; remove duplicated fields/helpers. |
| `agent/src/test/java/com/vibecode/agent/harness/GoalJudgeEvidenceCollectorTest.java` | CREATE | FR1/FR2/NFR1 collector bounds, redaction order, parsing shapes, dedupe/cap, snapshot/reset, concurrency tests. |
| `agent/src/test/java/com/vibecode/agent/harness/WorkTaskGoalJudgeTest.java` | MODIFY | FR2/NFR1 task-boundary tool-evidence redaction-before-truncation regression. |
| `agent/src/test/java/com/vibecode/agent/harness/HarnessTicketProcessorTest.java` | MODIFY | FR2/NFR1 taskless tool evidence and claim boundary-redaction regression. |
| `planning/fg-174-shared-judge-evidence/` | CREATE | Light suite `00` + `03`. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Add fg-174 index rows matching `00` status. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/GoalJudgeEvidenceCollectorTest.java`, `agent/src/test/java/com/vibecode/agent/harness/WorkTaskGoalJudgeTest.java`, `agent/src/test/java/com/vibecode/agent/harness/HarnessTicketProcessorTest.java` | FR1 collector ownership/bounds/dedupe/snapshot/reset; both judge paths still pass | `cd agent && mvn -B -q test` |
| FR2 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/GoalJudgeEvidenceCollectorTest.java`, `agent/src/test/java/com/vibecode/agent/harness/WorkTaskGoalJudgeTest.java`, `agent/src/test/java/com/vibecode/agent/harness/HarnessTicketProcessorTest.java` | FR2 redaction-before-truncation at 400/500/8,000 boundaries; taskless and task judge prompt boundary-secret regressions | `cd agent && mvn -B -q test` |
| NFR1 | Agent regression | `agent/src/test/java/com/vibecode/agent/harness/GoalJudgeEvidenceCollectorTest.java`, `agent/src/test/java/com/vibecode/agent/harness/WorkTaskGoalJudgeTest.java`, `agent/src/test/java/com/vibecode/agent/harness/WorkTaskHarnessExecutorTest.java`, `agent/src/test/java/com/vibecode/agent/harness/WorkTaskModeTest.java`, `agent/src/test/java/com/vibecode/agent/harness/HarnessTicketProcessorTest.java` | NFR1 concurrent bounded observation; existing judge/task/ticket flows unchanged | `cd agent && mvn -B -q test` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author self-check | None. | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `1247bffc` | `cd agent && mvn -B test` passed (1796 tests, 10 skipped); targeted collector/task/ticket judge tests passed; `node planning/verify-matrix.js --suite fg-174` 3/3 passed; planning checks and `git diff --check` clean | PR #653 open (stacked on #652 `feat/fg-166-multi-agent-qa-judge`, retarget to `master` after #652 merges); shared collector extracted, taskless boundary leak fixed, both judge paths preserved. |
