# 02 — Design (fg-172)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), file
> operations (`04`), status/deferrals (`00`).

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Agent eval diff | Yes | `agent/src/main/java/com/vibecode/agent/eval/EvalRunner.java` (`diffLines`) | At >1,000,000 matrix cells returns `new LineDiff(newLines, oldLines.size())`, treating every new line as added. |
| Evaluator tamper checks | Yes | `EvalGrader.java` (`hasTamperingLine`, test-file integrity) | Consumes `FileChange.addedLines`, so the legacy fallback causes false `skip_or_only` failures for large test files. |
| Gate script/tests | Yes | `scripts/eval-gate.sh`, `scripts/eval-gate.test.sh` | Hermetic local script and 41 tests, but script header says Jenkins wiring is deferred. |
| Jenkins pipeline | Yes | `Jenkinsfile` `Checks` parallel stage (docs-only guarded) | No eval-gate stage; `Checks` stages run after `Setup` and use `nodejs('Node')`. |
| Local verification | Yes | `scripts/verify-local.sh` | Runs planning/agent/credential checks but not `scripts/eval-gate.test.sh`. |
| Fixture reports | No | repo checked | No committed baseline/candidate reports for the CI stage contract. |
| Backend/frontend/DB | Yes (unchanged) | `backend/`, `frontend/` | No change needed. |

**Key insight:** keep the pure agent diff self-contained with a linear-space
Myers path and a deterministic fallback, and wire the existing gate script into
the existing non-docs-only `Checks` parallel block using fixed committed
reports plus the hermetic contract suite.

## Design summary

`EvalRunner.diffLines()` keeps the current deterministic LCS algorithm when
the line matrix has at most `LCS_CELL_LIMIT` (1,000,000) cells. Above the cap,
`linearSpaceDiff` first strips common prefix/suffix lines, uses the LCS path on
the remaining middle when it is small enough, otherwise runs Myers
divide-and-conquer on the middle with forward/reverse fronts (`myersBisect`) and
an explicit range stack (`myersDiff`). Myers uses `int[]` front arrays sized
O(N+M) and a deterministic work budget (`LARGE_DIFF_WORK_BUDGET`, 16,000,000
operations) checked on each diagonal/equality step. If the budget is exhausted
or the algorithm cannot make progress, `multisetFallback` produces a
deterministic O(N+M) line-multiset result that preserves new-line order and
does not mark unchanged duplicate lines as added. Added lines stay ordered by
new-file position and deletions are counted exactly for the normal Myers path;
results feed the existing `FileChange`/grader/report path unchanged.

D5 adds a dedicated `Eval Regression Gate` stage inside the existing `Checks`
parallel block, guarded by `env.DOCS_ONLY != 'true'` (and its parent `Checks`
guard). Under `nodejs('Node')`, a bounded shell step disables command tracing,
runs `bash scripts/eval-gate.test.sh`, then runs
`scripts/eval-gate.sh` against fixed committed JSON fixtures
(`scripts/fixtures/eval-gate/baseline.json` and `candidate.json`) with explicit
`EVAL_MAX_PASS_RATE_DROP=0.05` and `EVAL_MAX_COST_INCREASE=0.20`. No build
parameters, report bodies or env interpolation reach the command; any non-zero
exit fails the parallel branch and the build. `scripts/verify-local.sh` also
runs the eval-gate contract tests in its full local pass.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| Raise the LCS matrix cap | Minimal code change | Still O(N*M) memory; large files still explode or fall back. | Rejected. |
| Full Myers with stored per-D trace | Simple implementation | O(D^2) trace memory defeats bounded memory. | Rejected; use divide-and-conquer fronts + stack. |
| Use git/external diff process | Reuses system tool | External dependency, nondeterministic tool availability and parsing/security surface. | Rejected; pure in-process Java. |
| Parameterize Jenkins report paths | Flexible operator overrides | Build parameters could point at untrusted paths/interpolate into shell; unnecessary while D3 is deferred. | Rejected; fixed committed fixtures, deferred live reports in `00` D1. |
| Run only `scripts/eval-gate.test.sh` in CI | No fixtures needed | Does not prove the direct command contract the stage will use. | Rejected; run both test and fixture invocation. |

## Contracts

- `EvalRunner.LineDiff`: ordered added `List<String>` and deleted count; used
  only inside eval grading; small-diff path unchanged.
- Gate CLI: `scripts/eval-gate.sh --baseline <report.json|report.md>
  --candidate <report.json|report.md>`; exit 0 within thresholds, 1 breach or
  incomplete report, 2 usage/input/threshold error.
- Jenkins stage: fixed stage name `Eval Regression Gate`; fixed fixture paths;
  explicit threshold env values; no `params.` or `${...}` interpolation.
- Output: gate prints only `eval-gate: PASS|FAIL`, fixed metric summary lines;
  `set +x` prevents shell tracing; report contents/secrets are never printed.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Pathological huge diff exceeds budget | Very large completely different files | `DiffBudgetExceeded` caught after work budget | Deterministic multiset fallback; 5000-line replacement test bounded by timeout | Review result; raise budget only with evidence (`00` D2) |
| Myers split makes no progress | Edge equality/range case | Guard returns budget exceeded/fallback | Fallback produces deterministic counts; scattered/repeated tests cover splits | Fix regression test if new case appears |
| Tamper false positive on large file | Unchanged skip marker in large test file | Grader flags `skip_or_only` | Exact added lines from linear-space diff; large tamper test passes | Fix diff, not grader waiver |
| Real tamper added to large file | New `it.only` line | Grader test-integrity reason | New tamper regression asserts failure | Investigate model change; do not waive |
| Gate breach/malformed report | Candidate regression or bad input | `eval-gate.sh` exits 1 or 2 | Stage fails build; hermetic tests cover both | Fix report or candidate change |
| CI stage leaks logs | Report content or command trace | Shell `set +x`; summary-only gate | Secret non-echo and bounded-line assertions in shell tests | Rotate exposed material; keep fixtures non-sensitive |
| Docs-only PR runs heavy stage | Stage not guarded | Docs-only classifier + stage `when` | Parent/own `when` and classifier assertions in shell test | Fix Jenkinsfile guard |

## Security considerations

- **Protected path:** `Jenkinsfile` is a publishing protected path; this change
  is made on a human-scoped task branch and reviewed as a CI/infra change.
  Agent runtime buffered publishing guard remains unchanged.
- **Input handling:** CI uses only fixed repository-relative fixture paths and
  literal threshold values; no build parameters, env interpolation or user
  report paths enter the new stage.
- **Logging/redaction:** the gate parses JSON/Markdown and prints only fixed
  summary fields; it never prints report command outputs or raw fields.
  `set +x` avoids shell tracing. Shell tests assert secret-shaped report fields
  are not echoed and output stays bounded.
- **Resource bounds:** no N*M matrix above the cap; Myers work is capped
  deterministically; fallback is O(N+M) memory/time; tests assert bounded time.
- **Fail-closed behavior:** existing invalid/missing/aborted/budget-exceeded
  gate checks exit non-zero and fail the Jenkins stage.

## Performance

- Small files (<=1M cells) keep the existing LCS path (cost unchanged).
- Large files with typical small edits benefit from prefix/suffix trimming and
  O(ND) Myers time with O(N+M) memory.
- Pathological edits stop at the deterministic 16M-step budget and fall back
  to O(N+M) multiset matching; tests bound 5000-line full replacement and
  20k-line distant changes within 10 seconds.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Repeated identical lines matched out of order by fallback | Non-minimal counts only in budget-exhausted pathological case | Deterministic fallback, bounded time; normal paths use exact Myers/LCS |
| Myers recursion depth on large ranges | Stack/memory risk | Explicit `ArrayDeque` range stack, no recursion |
| CRLF/LF or final newline semantics change | Diff noise/false positives | Keep `String.lines()` and common prefix/suffix behavior; line-ending tests |
| Committed fixtures drift from report schema | Gate exits 2 in CI | Shell fixture contract test invokes gate with explicit defaults and fails on drift |
| Local `verify-local.sh` runtime increases | Slight local pass time | Runs only hermetic shell test; bounded (~1s) |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Myers bisect coordinates/progress guards | Off-by-one could infinite-loop or mis-count | FR1 tests: 1.44M cells additions/deletions/replacements, scattered edits, repeated lines, timeout cases |
| Budget/fallback determinism | Fallback must not reintroduce false tamper positives | FR2 tamper test plus fallback/duplicate-line tests |
| Jenkins stage placement/syntax | Declarative parallel stage must parse and stay docs-only guarded | Shell stage-extraction/contract tests; local shell checks; no Groovy test harness locally |
| CI logs/paths | Untrusted paths or report content could leak | Fixed paths/no params assertions, `set +x`, secret non-echo and output-bound assertions |

## Rollout

1. Merge the agent diff change and CI stage together; no feature flag or schema
   migration. CI immediately exercises the gate fixtures and hermetic tests.
2. Rollback: revert the commit, restoring the previous `diffLines` fallback and
   local-only gate invocation; no persisted state to clean up.
