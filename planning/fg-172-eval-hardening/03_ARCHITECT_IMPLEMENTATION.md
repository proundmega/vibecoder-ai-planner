# 03 — Implementation (fg-172)

## Plan

1. Replace the large-file diff fallback in `EvalRunner` with bounded
   linear-space Myers plus deterministic budget fallback, preserve the small LCS
   path, and add large-file correctness/tamper/bounds tests — verify:
   `cd agent && mvn -B -q test`.
2. Add committed eval-gate fixture reports, wire the non-docs-only Jenkins
   `Eval Regression Gate` stage and extend `scripts/eval-gate.test.sh` for the
   CI command contract plus redacted/bounded logs and docs-only classification;
   run the gate test from `verify-local.sh` — verify:
   `bash scripts/eval-gate.test.sh`.
3. Update gate/protected-path guidance, planning suite and index rows; run
   planning checks, matrix and full local verification.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/eval/EvalRunner.java` | MODIFY | Preserve LCS <=1M cells; add linear-space Myers, deterministic work budget and multiset fallback; keep output/redaction path. |
| `agent/src/test/java/com/vibecode/agent/eval/EvalRunnerTest.java` | MODIFY | Add FR1/FR2/NFR1 large-file additions/deletions/replacements, scattered edits, repeated lines, endings/whitespace, empty/one-line/identical, bounds and tamper regressions. |
| `Jenkinsfile` | MODIFY | Add docs-only-guarded `Eval Regression Gate` stage in `Checks` parallel area running hermetic test and fixed-fixture gate with explicit defaults. |
| `scripts/eval-gate.sh` | MODIFY | Update header/protected-path guidance to document CI wiring and summary-only output contract. |
| `scripts/fixtures/eval-gate/baseline.json`, `candidate.json` | CREATE | Fixed non-sensitive JSON report fixtures for the CI gate command contract. |
| `scripts/eval-gate.test.sh` | MODIFY | Add CI stage structure/command contract, fixture pass/fail, secret non-echo/bounded output and docs-only classification tests. |
| `scripts/verify-local.sh` | MODIFY | Run `bash scripts/eval-gate.test.sh` in the full local verification pass. |
| `AGENTS.md` | MODIFY | Document the eval gate step/ci contract and bounded output expectation. |
| `planning/fg-172-eval-hardening/` | CREATE | Planning suite `00`–`03` with requirements, assumptions, impact, design, matrix, review and results. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Add/index fg-172 status rows; fg-37 DONE history untouched. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalRunnerTest.java` | Large-file >1M cells additions/deletions/replacements, scattered edits, repeated lines, identical/empty/one-line, endings/whitespace, small-path preservation | `cd agent && mvn -B -q test` |
| FR2 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalRunnerTest.java`, `agent/src/test/java/com/vibecode/agent/eval/EvalGraderTest.java` | Large test file with unchanged skip marker passes; new skip/only line fails; existing deleted/skip/only integrity tests stay green | `cd agent && mvn -B -q test` |
| FR3 | Shell/CI contract | `scripts/eval-gate.test.sh` | Jenkins stage exists with docs-only guard, Node tool, literal threshold/fixture command, no params/interpolation, summary-only redacted output, fixture pass/regression fail, docs-only classification | `bash scripts/eval-gate.test.sh` |
| NFR1 | Agent unit + shell/planning | `agent/src/test/java/com/vibecode/agent/eval/EvalRunnerTest.java`, `scripts/eval-gate.test.sh` | Timeout-bounded huge replacement/distant-edit cases; fail-closed gate inputs preserved; secret non-echo/bounded logs; stage fixed paths; planning checks and indexes | `cd agent && mvn -B -q test` + `bash scripts/eval-gate.test.sh` |

Name tests with the requirement ID (`FR1`) so evidence can be mapped. Run
`node planning/check-planning.js` plus the matrix commands.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Author self-check | None | Implementation and local verification recorded in Results; independent review pending PR review | pending |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `37705787` | `cd agent && mvn -B test` 1779 tests / 0 failures (10 skipped, `EvalRunnerTest` 22); `bash scripts/eval-gate.test.sh` 55 passed; `bash scripts/verify-local.sh` passed (backend 293 suites / 3922 tests; frontend 94 files / 908 tests; contract 45; planning checks); `node planning/verify-matrix.js --suite fg-172` 4/4 passed | PR #655 in review; implementation and tests passed |
