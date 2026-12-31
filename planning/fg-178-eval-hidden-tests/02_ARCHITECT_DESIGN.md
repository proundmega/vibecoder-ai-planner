# 02 — Design (fg-178)

> **Owns:** current-state audit, chosen design, contracts, failure modes,
> security and review focus.
> **Not here:** requirements (`01`), verification matrix (`03`), status (`00`).

## Current state

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Manifest/corpus | yes | `agent/src/main/java/com/vibecode/agent/eval/EvalTaskManifest.java`, `EvalCorpusLoader.java` | No hidden-test schema or hidden asset loading; unknown `hidden_tests` field rejected. |
| Runner/grader | yes | `EvalRunner.java`, `EvalGrader.java` | Grader only sees `addedLines`; no removed lines, no grading-time hidden execution or report evidence. |
| Report/gate | yes | `EvalReportWriter.java`, `scripts/eval-gate.sh` | No hidden/removed-test fields; existing schema version 1 consumers read aggregate/task metrics only. |
| Sandbox seams | yes | `SandboxRunner`, `DockerSandboxRunner`, `SandboxPaths`, `SandboxSpec`, `VerificationRunner` | Workspace upload guard only allows `/workspace`; no isolated hidden upload channel or network-disabled grading spec. |

**Key insight:** keep hidden execution and removed-test analysis inside the
existing eval package, reusing the sandbox upload/exec seam with a separate
`/tmp/vibecode-eval-hidden/...` guard and a fresh network-disabled grading
sandbox. No backend/DB/API change is needed.

## Design summary

- Manifest adds optional `hidden_tests`:
  `{"files":[{"source":"hidden/x.test.js","target":"tests/x.test.js"}],
  "setup":[...],"verify":[...]}`. `source` is a literal relative path under
  `hidden/`, `target` is a literal relative path inside the hidden temp root.
  Loader reads bounded regular non-symlink files from the task directory and
  attaches bytes to `HiddenFile` (toString never exposes content). Missing
  `hidden_tests` yields empty config and exact existing behavior.
- Hidden execution happens in `EvalRunner` after the candidate sandbox is
  destroyed and the workspace diff collected, before grading. A fresh grading
  sandbox is created from `sandboxConfig.specFor(workspaceDir).withNetworkDisabled()`.
  `EvalHiddenTestRunner` stages files in a private host temp dir, uploads via
  `SandboxRunner.putIsolatedFile` to `/tmp/vibecode-eval-hidden/<task>-<nonce>/...`,
  then runs `hidden_setup`/`hidden_verify` with `EVAL_HIDDEN_DIR`,
  `EVAL_WORKSPACE=/workspace`, `EVAL_TASK_ID`, bounded output bytes/time and
  redaction. Host temp files are deleted in `finally`. A hidden-configured task
  that fails before grading reports `configured=true`, `passed=false` and
  `not_run=true` (with `hidden_tests_not_run` reason) instead of a misleading
  not-configured success.
- Grading adds hidden pass/fail (`hidden_tests_failed` reason when configured and
  failed/missing) and per-line removed-test analysis for modified test files
  with non-empty removed lines. Failure reason:
  `test_integrity_failed:removed_test_lines:<path>`.
- `EvalDiffParser` provides exact LCS for small files, an O(n) multiset fallback
  for large files (>1M cells) that cancels moves instead of marking all lines
  changed, and a bounded unified-diff parser handling add/delete/modify/binary/
  rename-only headers. `TestRemovalAnalyzer` classifies significant declaration/
  assertion lines, normalizes whitespace/comments, cancels moved/renamed lines
  by normalized multiset, returns bounded evidence (max 20 findings) and fails
  conservatively for inputs over 100k diff lines with removals.
- Default workspace diff collection only suppresses a content-match rename when
  the deleted and added paths have the same test/non-test classification and
  neither path matches `forbidden_paths`; otherwise the deleted path stays in
  the change list so deleted-test integrity and forbidden-path gates evaluate
  both paths.
- Report schema remains `schema_version: 1` with additive task fields:
  `hidden_tests` (`configured`, `passed`, `not_run`, `setup_passed`,
  `verify_passed`, `timed_out`, `files_count`, `duration_ms`, bounded
  `failure_reasons`, bounded/redacted `commands`) and
  `removed_test_analyses` (path, counts,
  truncated/large flags, bounded evidence). Changes add bounded `removed_lines`
  and `removed_lines_truncated`. Markdown mirrors the evidence; absent configs
  report `configured=false` and empty analyses.

## Manifest and report contracts

Corpus schema addition (snake_case on disk):

```json
"hidden_tests": {
  "files": [
    {"source": "hidden/regression.hidden.test.js",
     "target": "tests/regression.hidden.test.js"}
  ],
  "setup": ["node --version"],
  "verify": ["node \"$EVAL_HIDDEN_DIR/tests/regression.hidden.test.js\""]
}
```

Bounds/validation: 1–50 files, 1 MiB/file, 4 MiB total, 50 commands per phase,
2000 chars/command, no control chars, unique sources/targets, source under
`hidden/`, target literal relative path, verify non-empty, and no network/cloud
commands (`curl`/`wget`/netcat/ssh/scp/rsync/ftp, git clone/fetch/pull/push,
package-manager install/publish, docker/kubectl/cloud CLIs/gh, `http(s)://`).

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Malformed hidden manifest | Bad shape/path/duplicate/network command | `EvalTaskManifest.parse` / `EvalCorpusLoader` throws before any clone | Manifest/loader tests fail closed | Fix corpus task |
| Missing/symlinked/oversized hidden asset | Deleted/symlink/large file in corpus | Loader rejects path/symlink/size | Loader tests cover missing/symlink/oversized | Restore trusted fixture under `hidden/` |
| Hidden injection/exec/setup failure | Upload error, non-zero setup/verify, sandbox unavailable | `EvalHiddenTestRunner` returns failed result + false success; grader adds `hidden_tests_failed`; task fails | Hidden fail/timeout/malformed tests | Inspect hidden commands/output in report |
| Hidden timeout/budget | Remaining task deadline expires | ExecRequest timeout + task `timed_out`/`budget_exceeded` fail closed | Timeout test | Increase task timeout or simplify hidden suite |
| Removed assertion in modified test | Candidate deletes/rewrites significant test line | Removed line unmatched after normalized multiset cancellation | Grader test asserts integrity failure + report evidence | Restore test assertion |
| Safe move/rename/whitespace/comment edit | Reordered test block or comment/whitespace edit | Normalized added-line match cancels removal; rename-only parser yields no removed lines | Analyzer/grader tests pass without tamper | n/a |
| Large diff fabricates removals | Huge modified test file | LCS cap falls back to O(n) multiset; analyzer over 100k lines fails conservatively with bounded evidence | Large-input tests | Split test file or review evidence |
| Report consumer compatibility | Existing `eval-gate.sh`/readers consume report | Additive fields keep schema version 1; existing gate tests unchanged | `EvalReportWriterTest` + `eval-gate.test.sh` | No action |

## Security considerations

- Hidden content is trusted corpus data and never written into the candidate
  workspace or prompt; candidate agent runs before hidden upload/injection and
  its sandbox is destroyed before hidden execution.
- `putIsolatedFile` is a separate Docker path guard confined to
  `/tmp/vibecode-eval-hidden/`, rejects workspace/escape paths, symlinked
  parents and symlinked root; uploads happen in a `--tmpfs /tmp` sandbox.
- Hidden grading sandbox uses `withNetworkDisabled()` (no egress allowlist,
  proxy, origin CA/mTLS or services), and hidden commands are statically
  rejected if they reference network/cloud tools or URLs.
- All hidden commands/output/failure reasons are bounded and redacted with
  `SecretRedactor` at runner and report layers; host temp files are private
  (0700/0600 best-effort POSIX) and deleted in `finally`.
- Grading remains deterministic and model-independent: hidden pass/fail and
  removed-test findings are objective; malformed/unsafe configuration fails
  closed.

## Rollout

1. Land agent eval/harness code, fixtures, tests and docs; existing tasks
   without `hidden_tests` behave identically and reports remain schema version 1
   with additive fields.
2. Rollback: revert commit; no database migration or persisted data category
   changes. Existing eval reports remain readable because all additions are
   optional metadata.

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Hidden isolation | Hidden files could leak to candidate workspace/prompt or escape `/tmp` root | `EvalHiddenTestsTest`, `EvalOpenCodeAgentTest`, `SandboxPathsTest`, Docker isolated upload test |
| Network/cloud prevention | Hidden commands/scripts could reach cloud | Manifest command rejection + `withNetworkDisabled` spec test + `EvalHiddenTestRunner` env/timeout tests |
| Removed-test false positives | Moves/renames/whitespace/comments could fail legit edits | `EvalTestRemovalAnalysisTest` move/rename/whitespace/comment cases and large-file fallback |
| Report/gate compatibility | New fields could break consumers or truncation bounds | `EvalReportWriterTest`, `scripts/eval-gate.test.sh`, existing eval suites |
