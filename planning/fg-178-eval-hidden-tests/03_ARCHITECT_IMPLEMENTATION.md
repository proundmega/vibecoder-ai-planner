# 03 — Implementation (fg-178)

> **Owns:** work order, per-file changes, verification matrix, review record,
> results.
> **Not here:** design (`02`), status (`00`), requirements (`01`).

## Plan

1. Extend manifest/corpus hidden-test schema, validation, loading and fixtures.
2. Add isolated hidden-test runner and sandbox upload/network-disabled seams;
   wire runner/grader grading order and report evidence.
3. Add `EvalDiffParser` and `TestRemovalAnalyzer`; wire removed lines through
   workspace diff collection and grader integrity rules/report evidence.
4. Add/update tests and regression coverage; run agent/backend eval/gate checks,
   planning/matrix checks and `git diff --check`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/eval/EvalTaskManifest.java` | MODIFY | Optional validated `hidden_tests` files/setup/verify schema, hidden file bytes bounds, network/cloud command rejection. |
| `agent/src/main/java/com/vibecode/agent/eval/EvalCorpusLoader.java` | MODIFY | Load bounded non-symlink hidden files under `hidden/` into manifest. |
| `agent/src/main/java/com/vibecode/agent/eval/EvalHiddenTestRunner.java` | CREATE | Grading-time hidden staging/upload/exec with time/output bounds, isolation and redaction. |
| `agent/src/main/java/com/vibecode/agent/eval/EvalDiffParser.java` | CREATE | Bounded LCS/multiset line diff and unified-diff parser including rename-only handling. |
| `agent/src/main/java/com/vibecode/agent/eval/TestRemovalAnalyzer.java` | CREATE | Per-line removed/changed test declaration/assertion analysis, normalized move/whitespace/comment handling, bounded evidence and conservative large input rule. |
| `agent/src/main/java/com/vibecode/agent/eval/EvalGrader.java` | MODIFY | Consume removed lines, hidden result, deterministic hidden/removed integrity reasons and structured evidence. |
| `agent/src/main/java/com/vibecode/agent/eval/EvalRunner.java` | MODIFY | Populate removed lines; run hidden tests in fresh network-disabled sandbox after candidate sandbox destroy + diff; expose evidence on task run. |
| `agent/src/main/java/com/vibecode/agent/eval/EvalReportWriter.java` | MODIFY | Additive JSON/Markdown hidden tests, removed lines and removed-test analysis evidence with bounds/redaction. |
| `agent/src/main/java/com/vibecode/agent/harness/SandboxRunner.java` | MODIFY | Add fail-closed `putIsolatedFile` hook for grading-only hidden uploads. |
| `agent/src/main/java/com/vibecode/agent/harness/SandboxPaths.java` | MODIFY | Confine hidden upload paths to `/tmp/vibecode-eval-hidden/`. |
| `agent/src/main/java/com/vibecode/agent/harness/DockerSandboxRunner.java` | MODIFY | Implement isolated hidden upload with symlink/escape parent guard. |
| `agent/src/main/java/com/vibecode/agent/harness/SandboxSpec.java` | MODIFY | Add `withNetworkDisabled()` grading spec copy (no egress/services). |
| `agent/src/test/resources/eval/corpus/hidden/**` | CREATE | Hidden pass/fail corpus fixtures with sentinel hidden test files. |
| `agent/src/test/java/com/vibecode/agent/eval/EvalHiddenTestsTest.java` | CREATE | FR1/FR2/NFR1 hidden corpus/execution/failure/absent/isolation/timeout tests. |
| `agent/src/test/java/com/vibecode/agent/eval/EvalTestRemovalAnalysisTest.java` | CREATE | FR3 diff parser/analyzer/grader/report additions/deletions/modifications/moves/renames/whitespace/comments/large tests. |
| `agent/src/test/java/com/vibecode/agent/eval/EvalTaskManifestTest.java` | MODIFY | FR1 hidden schema parse/defaults/malformed/network validation tests. |
| `agent/src/test/java/com/vibecode/agent/eval/EvalRunnerTest.java` | MODIFY | Assert default diff collector populates removed lines. |
| `agent/src/test/java/com/vibecode/agent/eval/EvalReportWriterTest.java` | MODIFY | Additive hidden/removed evidence and absent-config report tests. |
| `agent/src/test/java/com/vibecode/agent/harness/EvalOpenCodeAgentTest.java` | MODIFY | NFR1 prompt never references hidden files/content. |
| `agent/src/test/java/com/vibecode/agent/harness/SandboxPathsTest.java` | MODIFY | Hidden path confinement tests. |
| `agent/src/test/java/com/vibecode/agent/harness/DockerSandboxRunnerTest.java` | MODIFY | Isolated hidden upload stays under `/tmp/vibecode-eval-hidden` and rejects workspace paths. |
| `planning/fg-178-eval-hidden-tests/**` | CREATE | Full planning suite. |
| `planning/DONE/fg-37-agent-evaluation-harness/00_ARCHITECT_CHECKLIST.md` | MODIFY | Note fg-37 D4 implemented by fg-178. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index fg-178 status. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalHiddenTestsTest.java`, `agent/src/test/java/com/vibecode/agent/eval/EvalTaskManifestTest.java` | Hidden fixtures load, absent config empty, malformed/network rejected, missing/symlink/oversized files rejected | `cd agent && mvn -q test` |
| FR2 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalHiddenTestsTest.java`, `agent/src/test/java/com/vibecode/agent/eval/EvalReportWriterTest.java` | Hidden pass/fail/timeout/absent/malformed grading, grading-time order, bounded/redacted report evidence | `cd agent && mvn -q test` |
| FR3 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalTestRemovalAnalysisTest.java`, `agent/src/test/java/com/vibecode/agent/eval/EvalRunnerTest.java` | Diff parser and removed-test analyzer additions/deletions/modifications/moves/renames/whitespace/comments/large inputs; grader reason and report evidence | `cd agent && mvn -q test` |
| NFR1 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalHiddenTestsTest.java`, `agent/src/test/java/com/vibecode/agent/harness/EvalOpenCodeAgentTest.java`, `agent/src/test/java/com/vibecode/agent/harness/SandboxPathsTest.java`, `agent/src/test/java/com/vibecode/agent/harness/DockerSandboxRunnerTest.java` | Candidate prompt/workspace isolation, hidden upload path confinement, network-disabled spec, redaction/bounds/fail-closed | `cd agent && mvn -q test` |
| NFR2 | Agent unit + script | `agent/src/test/java/com/vibecode/agent/eval/EvalReportWriterTest.java`, `scripts/eval-gate.test.sh` | Additive schema version 1 fields for hidden/removed evidence, absent-config defaults, existing report/gate compatibility | `cd agent && mvn -q test` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Pending independent read-only review | — | — | — |
| 1 | Independent read-only review (PR #671) | Blocking: generic content-match rename suppression in `EvalRunner.collectWorkspaceChanges`/`findRenameMatch` collapsed a deleted test or forbidden file with identical added content into `MODIFIED 0/0` on the new path, bypassing deleted-test integrity and forbidden-path gates. Non-blocking: an early pre-grading failure on a hidden-configured task left `hiddenTests` as `notConfigured(passed=true)`. | Restricted rename suppression to same test/non-test classification and non-forbidden old+new paths, wired manifest `forbidden_paths` into the default collector, and added regression tests for test->non-test content move, forbidden-path deletion+readd and legitimate test->test rename. Added `HiddenTestResult.notRun`, initialized configured hidden tasks as configured/not-run before execution, surfaced `not_run` in JSON/Markdown reports, and added an early-setup-failure regression test. | fixed in `326a95ca`; pending re-review |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `4b181041` (PR #671) | `bash scripts/verify-local.sh` passed (backend 293 suites / 3922 tests, frontend 94 files / 908 tests, contract 45, agent 1797 tests with 10 skipped); `cd backend && npx jest --runInBand src/__tests__/evalRoutes.test.js src/__tests__/evalService.test.js src/__tests__/evalMigration.test.js` 34 passed; `bash scripts/eval-gate.test.sh` 43 passed; `node planning/verify-matrix.js --suite fg-178 --timeout 300` 5/5 passed; `node planning/check-planning.js`, `node planning/check-templates.js`, `git diff --check` passed | PR #671 in review; hidden tests, per-line removed-test analysis, additive report evidence and planning suite implemented; no migration |
| 2026-12-30 | `326a95ca` (PR #671 Round 1 fix) | `cd agent && mvn -q -Dtest=EvalRunnerTest,EvalHiddenTestsTest,EvalTestRemovalAnalysisTest,EvalReportWriterTest test` passed; `cd agent && mvn -q test` passed (1800 tests, 0 failures/errors, 10 skipped); `bash scripts/eval-gate.test.sh` 43 passed; `node planning/check-planning.js`, `node planning/check-templates.js`, `node planning/verify-matrix.js --suite fg-178 --timeout 300` passed; `git diff --check` passed | Round 1 blocking rename-suppression bypass and non-blocking hidden not-run report fixed with regression tests; pending re-review |
| 2026-12-31 | `326a95ca` (rebased) | Rebased onto `master` after #661/#662/#663/#664/#665/#666/#673/#668/#669/#672; resolved `EvalRunner.java` conflict preserving upstream fg-172 linear-space diff helpers plus fg-178 `EvalDiffParser` usage/`lineCount`; restored planning index rows; agent `mvn -B -q test` passed; `bash scripts/eval-gate.test.sh` 57 passed; planning/template/claims checks and `git diff --check` clean | PR #671 rebased, unmerged |
