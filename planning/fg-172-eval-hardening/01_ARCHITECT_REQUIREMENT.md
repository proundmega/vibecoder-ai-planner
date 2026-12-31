# 01 — Requirement (fg-172)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), file operations
> (`04`), deferred table (`00`).

## Problem

`EvalRunner.diffLines()` uses an O(N*M) LCS matrix up to 1,000,000 cells and
falls back to `new LineDiff(newLines, oldLines.size())` above that cap. For a
large file this marks every new line as added, inflating changed-line counts
and causing false `test_integrity_failed:skip_or_only` results when unchanged
test lines contain existing skip/todo markers. Separately,
`scripts/eval-gate.sh` and its hermetic tests exist locally but no Jenkinsfile
stage invokes them, so regressions in the evaluation gate or its contract are
not enforced by CI.

## Goals

1. Replace the large-file diff fallback with a bounded, deterministic,
   linear-space line diff that reports exact added/deleted lines without
   allocating an N*M matrix.
2. Keep small-diff semantics, tamper detection, redaction and report bounds
   unchanged while eliminating false tamper positives on large files.
3. Wire the fast eval regression gate into the non-docs-only Jenkins `Checks`
   area with committed fixtures, explicit safe defaults and bounded output,
   and prove the CI contract in shell tests.

## Non-goals

- Live nightly full-corpus eval execution or provider credentials (`00` D1,
  fg-37 D3).
- New evaluation metrics, API/DB/frontend changes or LLM judges.
- Changing gate threshold defaults or weakening fail-closed behavior.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Preserving the existing deterministic LCS path at or below 1,000,000 cells keeps small-diff behavior stable. | Small-diff output could change and break existing grading expectations. | Existing `EvalRunnerTest` diff test and unchanged `lcsDiff` path. | validated |
| A2 | Myers divide-and-conquer with an explicit work budget plus a deterministic multiset fallback provides correct counts for normal large edits and bounded behavior for pathological files. | Large-file counts could be wrong or a pathologically huge diff could consume unbounded time. | New FR1/NFR1 tests for 1.44M+ cells, scattered edits, repeated lines, 5000-line full replacement and 20k-line distant edits. | validated |
| A3 | Jenkins agents have Node via `nodejs('Node')`, bash, and read access to fixed committed fixture files; no report contents need to be echoed. | The new CI stage would fail to start or leak data. | `scripts/eval-gate.test.sh` stage-structure/contract tests and local shell execution. | validated |
| A4 | Fixed committed fixture reports plus the hermetic gate test satisfy CI wiring while live candidate artifacts are deferred in fg-37 D3. | Reviewers could expect real candidate report collection in this ticket. | `00` D1 and FR3 fixture contract tests. | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | For files above the LCS matrix cap, `EvalRunner` computes line diffs with a bounded deterministic linear-space algorithm (Myers divide-and-conquer with a deterministic work budget and safe fallback), producing correct added/deleted counts and ordered added lines for additions, deletions, replacements, scattered edits, repeated lines, identical large files, line-ending/whitespace variants and empty/one-line inputs, while preserving the existing small-diff path. | `EvalRunnerTest` exercises all listed cases above 1,000,000 cells and asserts exact counts/added lines plus small-input behavior. |
| FR2 | Large-file diffs never turn unchanged test-file lines into added lines: a large test file with an existing `it.skip` marker and one new normal line passes tamper checks, while adding a genuine `it.only` line fails with the test-integrity reason; existing grader test-file integrity rules remain unchanged. | `EvalRunnerTest` large-file tamper regression plus existing `EvalGraderTest` integrity tests pass. |
| FR3 | Jenkinsfile adds an `Eval Regression Gate` stage in the non-docs-only `Checks` area that uses the Node tool, runs `scripts/eval-gate.test.sh`, then invokes `scripts/eval-gate.sh` on fixed committed baseline/candidate fixtures with explicit `0.05`/`0.20` thresholds, no build parameters, no env interpolation, bounded summary-only logs (`set +x`) and fail-closed failures. Docs-only PRs still classify as docs and skip the heavy checks; CI/script changes still classify full. | `scripts/eval-gate.test.sh` asserts the Jenkins stage structure/command contract, fixture pass/fail behavior, redacted bounded output, docs-only classification, and runs in Jenkins; stage steps fail the build on non-zero exit. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | Large-file diff memory is linear in line count, output is deterministic, pathological edits are time-bounded by the operation budget/fallback, and existing tamper/redaction/report bounds remain intact. Gate validation stays fail-closed on missing/malformed/aborted/budget-exceeded/threshold-error inputs; CI wiring uses only trusted fixed paths and never prints report contents/secrets; protected-path guidance and planning indexes are updated. | `EvalRunnerTest` timeout-bounded large-file cases pass; `scripts/eval-gate.test.sh` covers fail-closed cases, secret non-echo, stage contract and classification; planning checks/claim checks and matrix commands pass. |

## In scope

- Agent eval large-file line diff and regression tests.
- Jenkins `Eval Regression Gate` stage, committed fixture reports, gate script
  header/guidance, `verify-local.sh` local gate test step and shell contract
  tests.
- Planning suite, `PENDING.txt` and `planning/HARNESS_ROADMAP.md` index rows.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | None. | no backend route changes |
| Database/migrations | None. | no migration changes |
| Frontend | None. | no frontend changes |
| Agent/harness | Eval grading large-file diff implementation changes; no sandbox/model boundary change. | `agent/src/main/java/com/vibecode/agent/eval/EvalRunner.java` |
| Permissions/auth | None. | unchanged |
| Background jobs/external calls | Jenkins `Checks` parallel area gains a deterministic Node/bash gate stage; docs-only fast path unchanged. | `Jenkinsfile`, `scripts/eval-gate.sh`, `scripts/fixtures/eval-gate/` |
| Downstream tickets | Closes fg-37 D5 and D6; fg-37 D1-D4 remain in its register; live CI report production stays `00` D1. | `planning/DONE/fg-37-agent-evaluation-harness/00_ARCHITECT_CHECKLIST.md` (not rewritten) |
| Rollback | Revert the implementation commit; the legacy diff fallback and local-only gate return. | git revert; no data migration |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- Live candidate eval report ingestion/nightly corpus (`00` D1).
- Tuning/exposing the large-file Myers operation budget (`00` D2).

## Dependencies

- Depends on fg-37 (eval harness and local `scripts/eval-gate.sh`).
- Blocks: none.
