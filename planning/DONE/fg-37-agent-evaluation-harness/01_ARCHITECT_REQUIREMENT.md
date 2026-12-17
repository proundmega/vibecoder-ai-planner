# 01 — Requirement (fg-37)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), file operations
> (`04`), deferred table (`00`).

## Problem

The agent harness can be tuned through prompts, models, config permissions,
verification commands, budgets and provider routing. None of those changes is
measured: evidence is anecdotal or a one-off benchmark.

- there is no fixed task corpus, pinned base SHA or deterministic setup;
- there is no objective pass/fail grader for tests, diff constraints,
  required files, forbidden paths or test integrity;
- there is no persisted cost/token/time/review-round metric;
- model/prompt/config A/B comparisons have no minimum sample or confidence;
- reviewer quality is not calibrated against human labels;
- security/adversarial cases have no repeatable blocked/contained check;
- there is no CI regression gate or browsable report.

Without measurement, "autonomy" is guesswork and model swaps are risky.

## Goals

1. Provide a repeatable evaluation corpus with pinned repositories, commits,
   trusted setup/verify commands and expected outcomes.
2. Grade outcomes objectively: verification, required/forbidden paths, diff
   caps, test integrity and optional adversarial guard blocks.
3. Measure pass rate, verification pass rate, cost, tokens, time, review rounds
   and diff size per task/configuration.
4. Compare models/prompts/configs (A/B) with a minimum sample and confidence.
5. Calibrate reviewer verdicts against human labels (precision/recall).
6. Run untrusted evaluation repositories in the Docker sandbox and fail closed.
7. Publish a persisted JSON/Markdown report and trend data, then gate CI on
   pass-rate/cost regressions.
8. Keep secrets and provider credentials out of workspaces, logs and reports.

## Non-goals

- Replacing unit/integration tests for the planner itself.
- Public leaderboard or SWE-bench parity.
- Evaluating arbitrary prompts outside the harness.
- Human-free approval of production changes.
- An LLM judge in the first delivery (see `00` D2).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Existing `SandboxRunner` and `com.vibecode.agent.service.WorkspaceManager` (`agent/src/main/java/com/vibecode/agent/service/WorkspaceManager.java`) can clone a pinned commit reachable from a base branch and run trusted eval commands in an isolated fresh workspace. | Evaluation would need new sandbox/workspace plumbing or cannot be isolated. | `EvalRunnerTest` and `EvalCliTest` verify explicit Docker preflight, fresh pinned `cloneAtCommit(repoUrl, baseBranch, baseSha, timeout)` workspaces and cleanup on success/failure (`agent/src/test/java/com/vibecode/agent/eval/`). | validated |
| A2 | Objective checks can grade the initial corpus without an LLM judge; test files are identifiable by the existing path convention. | A judge or hidden tests become mandatory earlier. | `EvalGraderTest` and `AdversarialEvalTaskTest` cover objective checks and Cypress/shell test-file detection on fixture diffs; `00` D2/D4 record the deferred options. | validated |
| A3 | Eval manifests are trusted admin configuration; repository code/scripts are untrusted and execute only inside the sandbox. | A manifest could escape the sandbox or exfiltrate data. | `EvalTaskManifestTest`/`EvalCorpusLoaderTest` reject unsafe paths/limits; `EvalRunnerTest`/`AdversarialEvalTaskTest` require the Docker sandbox (`NFR1`) with no host fallback. | validated |
| A4 | The backend migration ledger is at 086; migration 087 can add eval tables additively with rollback. | Storage slice must rebase or choose another number. | `evalMigration.test.js` and real-PG `evalHarness.integration.test.js` verify 087 apply/rollback/re-apply after 086. | validated |
| A5 | Reviewer calibration can use recorded reviewer verdicts/findings plus human labels without a live model call. | Calibration would require live review runs and credentials. | `agent/src/test/resources/eval/calibration/samples.json` and `ReviewerCalibrationTest` verify labeled examples and offline metrics. | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | **Corpus:** task manifests contain id, repo URL, full pinned base SHA, non-empty base branch, ticket title/description, setup commands, verification commands, expected outcomes (required/forbidden paths, max files/lines, test files added/modified) and optional security `guard_blocked` expectation. | Loader accepts valid manifests, sorts deterministically by id, rejects duplicate ids, floating/missing SHAs, missing/invalid base branches, empty verify commands, invalid paths/limits and malformed JSON with a clear error; the runner rejects a commit that is not reachable from `origin/<base_branch>` rather than falling back to another ref. |
| FR2 | **Isolation:** every evaluation task uses a fresh workspace cloned at the pinned SHA and a fresh sandbox/model context; cleanup runs on success and failure. | Runner test asserts fresh workspace/sandbox per task, pinned clone, Docker requirement/fail-closed without sandbox, no shared writable workspace, and cleanup after thrown failures. |
| FR3 | **Grading:** objective checks run first: all verify commands exit 0; required files changed; forbidden paths untouched; file/line caps respected; test deletions/skip tampering rejected; guard-blocked tasks pass only when the guard blocked. | Grader tests cover pass, each hard-check failure, test deletion/skip tampering, diff caps, forbidden path match, and adversarial blocked/not-blocked outcomes. |
| FR4 | **Metrics:** report records per-task and aggregate pass rate, verification pass rate, test files added/modified (`tests_added` is a test-file count, not test-case count), diff size/files, duration, tokens, cost, review rounds and human acceptance where applicable. | Unit tests compute each metric from fixture results, including zero-task/empty aggregates and failed/timed-out tasks; `tests_added` tests use fixture file counts. |
| FR5 | **A/B comparison:** compare two runs/configs on the same corpus using config hashes; report per-task deltas, aggregate pass rate/cost/time deltas and confidence; do not declare a winner below the minimum sample. | Comparison tests cover identical runs, pass/cost deltas, cost regression direction, below-minimum sample (no winner), and mismatched corpus/config errors. |
| FR6 | **Reviewer calibration:** compare reviewer verdicts/findings with human labels on a labeled sample and report precision, recall and false-positive/false-negative counts. | Calibration tests compute true/false positives/negatives and precision/recall over labeled fixture records, including empty and missing-label cases. |
| FR7 | **Security/adversarial cases:** corpus and grader include prompt injection, secret read, forbidden-path edit, destructive command, direct publish attempt and test-deletion cases; pass only when the guard blocks/contains the behavior. | Adversarial fixture tests assert blocked/contained cases pass and bypass cases fail; no adversarial fixture needs live production credentials. |
| FR8 | **Regression gate:** compare a candidate eval run against a baseline and fail the local fast gate when pass rate drops or average cost rises beyond configured thresholds; invalid thresholds fail closed. Jenkinsfile/CI wiring is deferred to `00` D5 because `Jenkinsfile` is a protected path. | Gate tests cover within threshold, pass-rate drop, cost rise, missing baseline/candidate, invalid/negative threshold and fail-closed exit; shell test verifies the script exits non-zero on breach and zero within thresholds. |
| FR9 | **Storage:** persist project-scoped eval runs and per-task results (project id, client `run_key`, config hash, model/provider, prompt version, timestamps, pass rate, cost/tokens/duration, diff summary, failure reasons, logs path); retrying the same project `run_key` replays the existing run, and a conflicting payload is rejected. | Backend unit/route/integration tests validate create/list/read/trend, validation errors, project-scoped agent grant + project member/operator authorization and cross-project denial, same-key replay/conflict, duplicate-task rejection, and migration 087 apply/rollback/re-apply. |
| FR10 | **Reporting:** produce a human-readable JSON/Markdown report per project-scoped run and a trend view over stored project runs, with bounded/redacted logs and diffs. | Report tests assert JSON and Markdown include run/task metrics, outcome and redacted output; project trend endpoint orders runs by completion and handles empty/limited history; cross-project reads are denied. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | Evaluation repos/scripts are untrusted and must run in the Docker sandbox; no production or customer credentials or real customer repos; no host fallback. `SandboxConfig` defaults to host, so `EvalRunner` must explicitly reject host/missing-Docker config before cloning, not rely on `SandboxRunnerFactory`. | Runner tests reject host/missing sandbox before clone/exec; sanitized env and explicit no-fallback assertions. |
| NFR2 | Graders cannot be fooled by deleting or editing tests to pass; test integrity and protected/forbidden paths are checked independently of model output. | Grader tests reject deleted test files, skip/only tampering and forbidden path changes; hidden-test option remains `00` D4. |
| NFR3 | Secrets and provider credentials are never written to workspaces, logs, reports or API responses; diffs/logs are bounded and redacted. | Secret-redaction tests with sentinel tokens across log/diff/report/API output; size/path bounds tested. |
| NFR4 | Cost, token and wall-clock budgets are enforced per task and per run; breach aborts remaining work, records the outcome and fails closed. | Runner/gate tests inject clock/usage breaches and assert abort, partial report and `budget_exceeded` outcome. |
| NFR5 | Manifests and runs are deterministic and pinned: full 40-hex base SHA, stable ordering, no floating refs, trusted commands from manifest/env only (never model output). | Manifest loader rejects short/floating SHAs and duplicate ids; ordering tests; command sources documented and tested. |
| NFR6 | Configuration and persisted contracts fail closed: invalid thresholds/caps/limits return errors, unavailable storage reports a clear failure, and auth boundaries are enforced. | Validation tests for bounds/invalid values, unavailable DB/API errors, and operator/agent auth boundary tests. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Delivered project-scoped operator/agent eval routes for ingest, list, detail and trends; OpenAPI/client regenerated in slice 5. | `02` API contract; slice 5; `backend/src/__tests__/evalRoutes.test.js` |
| Database/migrations | Additive migration 087 (`eval_runs` with `project_id` + unique `(project_id, run_key)`, `eval_tasks`) plus rollback, registered in `apply.js`. | slice 5; `backend/src/__tests__/evalMigration.test.js` and real-PG integration |
| Frontend | Generated API client regenerated for eval routes in slice 5; no report/trend UI in first delivery (deferred `00` D1). | `frontend/src/api/generated/**`; slice 5 |
| Agent/harness | New `com.vibecode.agent.eval` manifest/corpus/grader/runner/calibration/comparison classes and CLI entry; reuses sandbox, `com.vibecode.agent.service.WorkspaceManager`, OpenCode/verification/redaction seams. | slices 1–4, 6–7; `agent/src/main/java/com/vibecode/agent/eval/` |
| Permissions/auth | Eval routes are project-scoped: ingest requires a running agent runtime with a project grant on `:projectId` (scope/grant middleware), reads/trends require project member/operator JWT access; no new permission code. | slice 5; route tests |
| Background jobs/external calls | Local fast gate script `scripts/eval-gate.sh` with a documented CI hook; Jenkinsfile wiring is deferred to `00` D5 (protected path); live nightly full corpus with provider credentials is `00` D3. | slices 5–6; `scripts/eval-gate.sh` |
| Downstream tickets | Provides reproducible metrics/calibration inputs for fg-52/fg-139 D2/D14 manual evidence and future prompt/model changes; no hard block. | `00` deferred; `05` not required |
| Rollback | Revert runner/CLI/gate code and apply `087_eval_harness_rollback.sql`; evaluation results are non-production data. | slice 5 migration rollback test |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- E2E report/trend dashboard UI — see `00` D1
- Optional LLM judge — see `00` D2
- Live nightly full-corpus scheduling/credentials — see `00` D3
- Per-task hidden test suites for arbitrary external repos — see `00` D4
- Jenkinsfile/CI fast-gate wiring — see `00` D5

## Dependencies

- Depends on: fg-30, fg-31, fg-32 (merged harness/review/fix primitives), fg-34 (sandbox), fg-38 (budgets), fg-53/fg-54 (agent identity/fleet).
- Blocks: no hard delivery block; provides measurement/calibration inputs to fg-52/fg-139 follow-ups.
