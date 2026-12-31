# 03 — Implementation (fg-165)

## Plan

1. Add the bounded strict labeled-sample loader, metrics/false-complete rate,
   threshold sweep and deterministic redacted JSON/Markdown report — verify:
   `GoalJudgeCalibrationTest`.
2. Add the offline calibration CLI and usage/error handling — verify:
   `GoalJudgeCalibrationTest` CLI cases.
3. Add the labeled fixture, planning suite/index rows and run agent plus
   planning checks.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/eval/GoalJudgeCalibration.java` | CREATE | Strict bounded sample loader, confusion/false-complete metrics, bounded missing frequencies, score-threshold sweep/recommendation and redacted JSON/Markdown emission. |
| `agent/src/main/java/com/vibecode/agent/eval/GoalJudgeCalibrationCli.java` | CREATE | Offline CLI entry reading one sample file and printing/writing reports. |
| `agent/src/test/java/com/vibecode/agent/eval/GoalJudgeCalibrationTest.java` | CREATE | FR1–FR4/NFR1 loader, metrics, sweep, report, truncation and CLI tests. |
| `agent/src/test/resources/eval/judge-calibration/samples.json` | CREATE | Labeled fixture covering TP/FP/FN/TN, aliases, missing frequencies and one unlabeled sample. |
| `planning/fg-165-judge-calibration-report/` | CREATE | Light planning suite (`00`, `03`). |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index fg-165 status. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/GoalJudgeCalibrationTest.java` | Fixture aliases/order and malformed/duplicate/trailing/oversize/symlink rejection | `cd agent && mvn -q test` |
| FR2 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/GoalJudgeCalibrationTest.java` | Confusion counts, precision/recall/F1/accuracy, false-complete rate, unlabeled/null metrics, bounded frequencies | `cd agent && mvn -q test` |
| FR3 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/GoalJudgeCalibrationTest.java` | Threshold sweep counts, safest recommendation, deterministic redacted JSON/Markdown and truncation | `cd agent && mvn -q test` |
| FR4 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/GoalJudgeCalibrationTest.java` | CLI help/usage, stdout JSON, output files and redacted failure | `cd agent && mvn -q test` |
| NFR1 | Agent regression | `agent/src/test/java/com/vibecode/agent/eval/GoalJudgeCalibrationTest.java` | Deterministic offline reports, redaction, bounds and full agent suite regression | `cd agent && mvn -q test` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent read-only review at `8af0640b` | 1 blocking: Markdown per-sample score used 1-decimal threshold rounding (`0.85` rendered as `0.9`); non-blocking: CLI JSON stdout mixed with status line, control chars trimmed before validation, ancestor symlink check, duplicate-key test gap, doc class count | Fixed in follow-up commit: per-sample score full precision, CLI status to stderr when JSON is stdout, raw control-character rejection, ancestor symlink walk, duplicate-key/ancestor tests; docs aligned | Re-review at `30ef5cc0` found remaining leading/trailing/C1 control-character gaps |
| 1 | Independent read-only re-review at `30ef5cc0` | 1 blocking: `aliasText` and textual `parseStringArray` trimmed before validation; `requireText` missed C1 controls U+0080–U+009F | Fixed in `c4719886`: validate raw node text before trimming in `aliasText`/textual `parseStringArray`, reject all `Character.isISOControl` code points in `requireText`, and add leading/trailing newline/tab plus C1 (`id`, textual/array `missing`, textual/array `expected_missing`) regression tests | pending re-review |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `ec633963` | `cd agent && mvn -B test` passed (1782 tests, 0 failures, 10 skipped; `GoalJudgeCalibrationTest` 9 tests pass); `node planning/verify-matrix.js --suite fg-165` 5/5 passed; `node planning/check-planning.js`, `check-templates.js`, `check-claims.js --strict` passed; `git diff --check` clean | PR #651 in review; tests passed |
| 2026-12-30 | `c7d26bc4` | Review fixes: `cd agent && mvn -B -Dtest=GoalJudgeCalibrationTest test` 9/9 passed; `node planning/verify-matrix.js --suite fg-165` 5/5 passed; `git diff --check` clean; planning checks passed | PR #651 review fixes; tests passed |
| 2026-12-30 | `c4719886` | Re-review fix: `GoalJudgeCalibrationTest` 10/10; `node planning/verify-matrix.js --suite fg-165` 5/5 (full agent suite via matrix passed); `git diff --check` clean; planning checks passed | PR #651 review fix; tests passed |
