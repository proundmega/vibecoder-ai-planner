# 01 — Requirement (fg-178)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), status (`00`).

## Problem

The fg-37 evaluation grader detects deleted test files and added skip/only
markers, but a candidate can weaken a modified test file by removing or
rewording assertions/declarations. The eval corpus also cannot define per-task
hidden tests to verify a fix objectively at grading time. Both gaps are tracked
as fg-37 D4.

## Goals

1. Extend the trusted eval corpus format with optional per-task hidden tests
   loaded from `hidden/` assets and validated fail-closed.
2. Execute hidden tests only at grading time in a fresh network-disabled sandbox
   and isolated temporary location outside the candidate workspace/prompt,
   with bounded time/output and redacted report evidence.
3. Add a robust line-diff/unified-diff parser and per-line removed-test analysis
   for modified test files, ignoring moves, rename-only changes, whitespace and
   comment edits, with bounded evidence and deterministic tamper rules.
4. Keep existing eval reports, gates and tasks without hidden tests
   backward-compatible.

## Non-goals

- External hidden-test repositories or a new evaluation service (`00` D1).
- Streaming/Myers diff implementation (`00` D2).
- Changing backend persistence/API schemas or adding a database migration.
- Changing existing adversarial or pass/fail semantics for tasks without
  hidden tests.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Eval task manifests are trusted operator config and repo code is untrusted; hidden assets live under the task's `hidden/` directory. | Malformed or escaped hidden assets could weaken grading or leak files. | Manifest/loader validation rejects bad paths, symlinks, duplicates, oversized files and network commands. | validated |
| A2 | Running hidden tests in a fresh sandbox after the candidate sandbox is destroyed and diff is snapshotted cannot expose hidden files to the candidate. | Hidden tests could leak into candidate context or diff. | Runner sequence, `/tmp/vibecode-eval-hidden` upload guard, network-disabled spec and isolation tests. | validated |
| A3 | Existing eval report JSON schema version 1 is additive; `eval-gate.sh` and existing report consumers ignore unknown fields. | New fields could break report parsing or gates. | `EvalReportWriterTest` and `scripts/eval-gate.test.sh` keep existing reports/matrices valid. | validated |
| A4 | Modified test files carry enough line diff evidence in `EvalGrader.FileChange` to analyze removals; tasks without hidden tests/removals keep existing behavior. | Grader would need raw file reads or could regress existing checks. | `EvalDiffParser` + `EvalRunner.collectWorkspaceChanges` populate removed lines; existing grader tests remain green. | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The manifest/corpus format optionally supports `hidden_tests` with `files` (`source` under `hidden/`, relative `target`), optional `setup` and non-empty `verify`. The loader loads hidden bytes from regular non-symlink files, enforces count/size bounds, rejects malformed/network/cloud config and duplicate ids, and leaves absent config empty. | Manifest/loader tests cover absent config, valid fixtures (pass/fail), missing/symlink/oversized files, duplicate/escaping paths, malformed JSON shapes and rejected network/cloud commands. |
| FR2 | The runner executes hidden files only after the candidate sandbox is destroyed and diff collected, in a fresh network-disabled grading sandbox uploading to an isolated `/tmp/vibecode-eval-hidden/...` location. Hidden failure/timeout/injection/malformed setup fails the task closed; hidden pass/fail appears in grader/report evidence; tasks without hidden tests make no extra sandbox/upload/exec calls. | `EvalHiddenTestsTest`, `EvalOpenCodeAgentTest` and `EvalReportWriterTest` cover hidden pass/fail/timeout/absent/malformed, grading order, env/bounds/redaction, prompt/workspace isolation and report JSON/Markdown fields. |
| FR3 | Per-line removed-test analysis for modified test files detects removed/changed test declarations/assertions via a robust line/unified-diff parser, ignores pure moves, rename-only changes, whitespace and comment edits, bounds large inputs conservatively, and emits deterministic tamper reasons plus structured report evidence. | `EvalTestRemovalAnalysisTest`, `EvalGraderTest`, `EvalRunnerTest` and `EvalReportWriterTest` cover additions, deletions, modifications, moves, renames, whitespace/comments, large inputs, diff fallback, grader reasons and report fields. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | Hidden tests never appear in the candidate workspace or prompt, never touch the network/cloud, are redacted/bounded and fail closed on any malformed setup/execution or unsafe upload path. | Isolation/prompt tests, `/tmp/vibecode-eval-hidden` path guard tests, network-disabled spec test, redaction/bounds assertions and malformed/timeout fail-closed tests. |
| NFR2 | Existing eval tasks, reports, gates and matrices remain compatible: schema additions are additive (`schema_version` stays 1), default behavior is unchanged when hidden tests/removals are absent, and existing suites pass. | Existing eval/gate/report tests plus `scripts/eval-gate.test.sh` and full agent eval suite pass; `EvalReportWriterTest` checks additive fields for absent config. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | None; no backend route/DB schema changes. | `02` audit; backend eval tests unchanged |
| Database/migrations | None. | no migration |
| Frontend | None. | n/a |
| Agent/harness | New eval diff parser/removed-test analyzer/hidden runner; manifest/corpus/runner/grader/report extensions; `SandboxRunner.putIsolatedFile` and `SandboxSpec.withNetworkDisabled`; sandbox path guards. | `agent/src/main/java/com/vibecode/agent/eval/**`, `agent/src/main/java/com/vibecode/agent/harness/**` |
| Permissions/auth | None. | n/a |
| Background jobs/external calls | None; hidden grading sandbox has network/services disabled and rejects network/cloud commands. | `EvalHiddenTestRunner`, `SandboxSpec.withNetworkDisabled` |
| Downstream tickets | Closes fg-37 D4; fg-37 D6 remains open. | `planning/DONE/fg-37-agent-evaluation-harness/00_ARCHITECT_CHECKLIST.md` |
| Rollback | Revert code/tests/docs; no migration rollback or stored-data change. | git revert |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- External hidden-test repositories/artifacts — see `00` D1.
- Streaming/Myers large-file diff — see `00` D2.

## Dependencies

- Depends on: fg-37 (evaluation harness and D4).
- Blocks: none.
