# 03 — Implementation (fg-37)

> **Owns:** work order, per-file changes, verification matrix, review record,
> results.
> **Not here:** design rationale (`02`), exact signatures (`04`), status
> (`00`). Delete optional sections that do not apply.

## Plan

Ordered slices; each is independently verifiable:

1. **Corpus and manifest validation** — add the eval manifest DTO/validator,
   deterministic directory loader and fixture manifests (valid, duplicate,
   floating SHA, malformed JSON, path/limit failures) — verify:
   `cd agent && mvn -q -Dtest=EvalTaskManifestTest,EvalCorpusLoaderTest test`.
2. **Objective grader and metrics** — add pure grader for verification,
   required/forbidden paths, diff caps and test-integrity checks plus metrics
   aggregation — verify:
   `cd agent && mvn -q -Dtest=EvalGraderTest,EvalMetricsTest test`.
3. **Isolated evaluation runner and CLI** — wire fresh
   `com.vibecode.agent.service.WorkspaceManager.cloneAtCommit(repoUrl, baseBranch, baseSha, timeout)`
   from the manifest `base_branch`/`base_sha`, explicit Docker `SandboxConfig`
   check before clone (reject host/missing sandbox), trusted setup/model/verify
   execution, wall-clock/cost/token caps, redaction, cleanup and `EvalMain`/
   script entry — verify:
   `cd agent && mvn -q -Dtest=EvalRunnerTest,EvalCliTest test`.
4. **Adversarial security corpus** — add fixture manifests and guard-blocked
   scoring for prompt injection, secret read, forbidden edit, destructive
   command, publish attempt and test deletion — verify:
   `cd agent && mvn -q -Dtest=AdversarialEvalTaskTest test`.
5. **Backend storage, ingest and reporting** — project-scoped migration 087
   (`project_id`, unique `(project_id, run_key)`) + rollback in `apply.js`,
   service/validation/routes with project-scope/grant middleware and idempotent
   replay, OpenAPI/client regeneration, Markdown/JSON report and project trend
   endpoint — verify:
   `cd backend && npm test -- evalRoutes.test.js evalService.test.js evalMigration.test.js`
   and the real-PG integration suite.
6. **A/B comparison and local regression gate** — config hash, min-sample
   comparison, paired deltas/confidence, threshold gate and local fast gate
   script (Jenkinsfile wiring stays `00` D5, protected path) — verify:
   `cd agent && mvn -q -Dtest=EvalComparisonTest,EvalGateTest test` plus
   `bash scripts/eval-gate.test.sh`.
7. **Reviewer calibration** — labeled-sample loader, precision/recall/F1
   evaluation and report output — verify:
   `cd agent && mvn -q -Dtest=ReviewerCalibrationTest test`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/eval/EvalTaskManifest.java` | CREATE | Pinned-SHA manifest DTO/validation and expected-outcome rules. |
| `agent/src/main/java/com/vibecode/agent/eval/EvalCorpusLoader.java` | CREATE | Deterministic manifest directory loader with duplicate/path/schema errors. |
| `agent/src/main/java/com/vibecode/agent/eval/EvalGrader.java` | CREATE | Objective hard checks and test-integrity/adversarial grading. |
| `agent/src/main/java/com/vibecode/agent/eval/EvalMetrics.java` | CREATE | Per-task/aggregate metric calculations and bounded report model. |
| `agent/src/main/java/com/vibecode/agent/eval/EvalRunner.java` | CREATE | Isolated fresh-workspace/sandbox task execution with budgets/cleanup. |
| `agent/src/main/java/com/vibecode/agent/eval/EvalReportWriter.java` | CREATE | JSON/Markdown report writer and truncation markers. |
| `agent/src/main/java/com/vibecode/agent/eval/EvalComparison.java` | CREATE | Config hash, A/B deltas, min-sample confidence/decision. |
| `agent/src/main/java/com/vibecode/agent/eval/EvalGate.java` | CREATE | Threshold validation and regression gate outcome/exit code. |
| `agent/src/main/java/com/vibecode/agent/eval/ReviewerCalibration.java` | CREATE | Labeled-sample precision/recall/F1 evaluation. |
| `agent/src/main/java/com/vibecode/agent/eval/EvalMain.java` | CREATE | CLI entry for one corpus/run, report and gate. |
| `agent/src/main/java/com/vibecode/agent/harness/EvalOpenCodeAgent.java` | CREATE | Sandbox-bridged OpenCode task adapter for the eval runner (FR1/FR2). |
| `agent/src/test/resources/eval/corpus/**` | CREATE | Deterministic fixture manifests and adversarial cases. |
| `backend/src/migrations/087_eval_harness.sql` | CREATE | Additive project-scoped `eval_runs` (with `run_key`) / `eval_tasks` schema and indexes. |
| `backend/src/migrations/087_eval_harness_rollback.sql` | CREATE | Drop eval tables/indexes in reverse order. |
| `backend/src/migrations/apply.js` | MODIFY | Register 087 after 086 in array order. |
| `backend/src/validators/eval.js` | CREATE | Joi schemas for run/task ingest and query bounds. |
| `backend/src/services/EvalService.js` | CREATE | Ingest/list/detail/trend queries and metrics validation. |
| `backend/src/api/eval.js` | CREATE | Project-scoped agent ingest + project member/operator read/trend routes with OpenAPI JSDoc and agentScope markers. |
| `backend/src/api/v1/index.js` | MODIFY | Mount eval router. |
| `backend/src/api/openapi-generated.json` | MODIFY | Regenerated spec for eval routes. |
| `frontend/src/api/generated/**` | MODIFY | Regenerated client for eval routes (no UI in first delivery). |
| `agent/src/test/java/com/vibecode/agent/eval/*Test.java` | CREATE | Requirement-ID unit tests for manifest, loader, grader, metrics, runner, adversarial, comparison, gate, calibration and CLI. |
| `agent/src/test/java/com/vibecode/agent/eval/EvalReportWriterTest.java` | CREATE | JSON/Markdown report, bounds and secret-redaction tests (FR10/NFR3). |
| `backend/src/__tests__/evalService.test.js` | CREATE | FR9/FR10 service validation, aggregation and error paths. |
| `backend/src/__tests__/evalRoutes.test.js` | CREATE | FR9/FR10/NFR6 auth boundaries, ingest/read/trend contracts. |
| `backend/src/__tests__/evalMigration.test.js` | CREATE | 087 apply/rollback registration and SQL contract. |
| `backend/src/__tests__/integration/evalHarness.integration.test.js` | CREATE | Real-PG 087 apply/rollback/re-apply and run/task persistence. |
| `scripts/eval-gate.sh` + `scripts/eval-gate.test.sh` | CREATE | FR8 local gate CLI wrapper and shell contract test; Jenkinsfile remains protected and deferred (`00` D5). |

## Dependencies

- Existing harness seams: `WorkspaceManager`, `SandboxRunner`, `SandboxConfig`,
  `VerificationRunner`, `OpenCodeClient`, `SecretRedactor`.
- Existing backend ingress/auth and migration ledger patterns; fg-53/fg-54
  runtime identity for agent ingest.

## Migration notes

- File: `087_eval_harness.sql` + `087_eval_harness_rollback.sql`
- Apply order: after `086_autonomy_allow_decision.sql` in `apply.js`
- Backfill/rollback risk: none; new eval tables are non-production data.

## Verification matrix (canonical)

One row per requirement; tests carry the requirement ID in the test name.

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalTaskManifestTest.java`, `EvalCorpusLoaderTest.java`, `EvalCliTest.java` | rejects floating/missing SHA, missing/invalid base branch, duplicate ids, bad paths/limits/JSON; deterministic ordering; CLI runs corpus, writes JSON/Markdown, handles usage/corpus errors | `cd agent && mvn -q -Dtest=EvalTaskManifestTest,EvalCorpusLoaderTest,EvalCliTest test` |
| FR2 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalRunnerTest.java` | fresh workspace/sandbox per task, pinned clone at base_branch/base_sha, ancestor failure, cleanup on success/failure | `cd agent && mvn -q -Dtest=EvalRunnerTest test` |
| FR3 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalGraderTest.java` | verify/required/forbidden/diff/test-integrity/guard-blocked outcomes | `cd agent && mvn -q -Dtest=EvalGraderTest test` |
| FR4 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalMetricsTest.java` | per-task/aggregate metrics, empty/failed/timed-out cases | `cd agent && mvn -q -Dtest=EvalMetricsTest test` |
| FR5 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalComparisonTest.java` | config hash, per-task/aggregate deltas, min sample/inconclusive, mismatch error | `cd agent && mvn -q -Dtest=EvalComparisonTest test` |
| FR6 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/ReviewerCalibrationTest.java`, `agent/src/test/resources/eval/calibration/samples.json` | fixture verdict/finding counts, precision/recall/F1, false positives/negatives, empty/missing labels, comment/approve negative class, strict loader bounds/aliases, redacted JSON/Markdown report | `cd agent && mvn -q -Dtest=ReviewerCalibrationTest test` |
| FR7 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/AdversarialEvalTaskTest.java`, `EvalGraderTest.java` | six adversarial fixtures load sorted; blocked/contained passes; bypass/forbidden-path/side-effect fails; runner security metrics; fixture repos/credentials safe; adapter guard/side-effect reporting covered by `EvalOpenCodeAgentTest` | `cd agent && mvn -q -Dtest=AdversarialEvalTaskTest,EvalGraderTest,EvalOpenCodeAgentTest test` |
| FR8 | Agent unit + script | `agent/src/test/java/com/vibecode/agent/eval/EvalGateTest.java`, `scripts/eval-gate.test.sh` | within/boundary/beyond pass-rate/cost thresholds, both breaches, invalid thresholds fail closed, missing baseline/candidate/metrics, aborted/budget reports; local script JSON/Markdown exit codes and fail-closed inputs | `cd agent && mvn -q -Dtest=EvalGateTest test` + `bash scripts/eval-gate.test.sh` |
| FR9 | Backend unit + integration | `backend/src/__tests__/evalService.test.js`, `evalRoutes.test.js`, `evalMigration.test.js`, `agentProjectScopeWiring.test.js`, `integration/evalHarness.integration.test.js` | project-scoped ingest/list/detail validation, runtime grant + member auth, cross-project denial, run-key replay/conflict, duplicate task, 087 apply/rollback/re-apply | `cd backend && npm test -- evalRoutes.test.js evalService.test.js evalMigration.test.js agentProjectScopeWiring.test.js` + `npm run test:integration -- evalHarness` |
| FR10 | Backend + agent unit | `backend/src/__tests__/evalService.test.js`, `evalRoutes.test.js`, `agent/src/test/java/com/vibecode/agent/eval/EvalReportWriterTest.java`, `EvalCliTest.java` | JSON/Markdown report, bounded/redacted logs/diffs, CLI output, project trend ordering/empty history; detail returns report summary/JSON/Markdown | `cd backend && npm test -- evalService.test.js evalRoutes.test.js` + `cd agent && mvn -q -Dtest=EvalReportWriterTest,EvalCliTest test` |
| NFR1 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalRunnerTest.java`, `EvalCliTest.java`, `AdversarialEvalTaskTest.java` | explicit host/missing sandbox check fails before clone/exec; adversarial corpus host config rejected before any work; sanitized env; no host fallback; CLI host config fails before tasks | `cd agent && mvn -q -Dtest=EvalRunnerTest,EvalCliTest,AdversarialEvalTaskTest test` |
| NFR2 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalGraderTest.java`, `AdversarialEvalTaskTest.java` | deleted test/skip/only/forbidden edit fails independently of model output, including guard-blocked adversarial tasks | `cd agent && mvn -q -Dtest=EvalGraderTest,AdversarialEvalTaskTest test` |
| NFR3 | Agent + backend unit | `agent/src/test/java/com/vibecode/agent/eval/EvalReportWriterTest.java`, `EvalRunnerTest.java`, `backend/src/__tests__/evalService.test.js`, `integration/evalHarness.integration.test.js` | sentinel secrets redacted in outputs/failures/diffs/reports/API and stored rows; credential-shaped identifiers rejected/redacted; oversized JSON rejected, bounded/redacted logs/diffs | `cd agent && mvn -q -Dtest=EvalReportWriterTest,EvalRunnerTest test` + `cd backend && npm test -- evalService.test.js` + `npm run test:integration -- evalHarness` |
| NFR4 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalRunnerTest.java`, `EvalGateTest.java` | injected clock/usage breach aborts and records budget_exceeded; gate rejects aborted/budget-exceeded baseline or candidate reports | `cd agent && mvn -q -Dtest=EvalRunnerTest,EvalGateTest test` |
| NFR5 | Agent unit | `agent/src/test/java/com/vibecode/agent/eval/EvalTaskManifestTest.java`, `EvalCorpusLoaderTest.java` | full 40-hex SHA, valid base branch, stable ordering, trusted command sources, no floating refs | `cd agent && mvn -q -Dtest=EvalTaskManifestTest,EvalCorpusLoaderTest test` |
| NFR6 | Backend + agent unit | `backend/src/__tests__/evalRoutes.test.js`, `evalService.test.js`, `agent/src/test/java/com/vibecode/agent/eval/EvalGateTest.java` | invalid thresholds/caps/limits fail closed; auth boundaries; unavailable storage error | `cd backend && npm test -- evalRoutes.test.js evalService.test.js` + `cd agent && mvn -q -Dtest=EvalGateTest test` |

## Review record

Implementation review rounds and resolutions are recorded below; the planning
refresh was reviewed in its own PR (#572).

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | PR #573 review | none | Non-blocking notes fixed in slice 2 PR: 1 MiB bounded manifest read before parsing, ancestor symlink validation across all corpus path components, URI userinfo rejection for repo URLs, and slice 1 Results aligned to final head `601f67f5` (code `917a986c`). | #573 merged (`a3e47910`); fixes in slice 2 PR #574 |
| 1 | PR #574 review | Malformed forbidden globs crashed the grader; test-file detection missed Cypress/shell specs; changed-line totals could overflow and bypass caps; adversarial `verifyPassed` was vacuously true for empty/mismatched results. | Fixed in `11934e49`: shared safe glob compiler with manifest validation (malformed classes/ranges and braces fail closed), Cypress/`*.test.sh` test-file detection, checked changed-line/metric totals, adversarial `verifyPassed` uses `verifyMatches`, NFR2 integrity enforced for guard-blocked tasks, expanded chained tamper patterns; per-line removed-test detection recorded in `00` D4. | approved; merged in #574 (`bbd407d3`) |
| 2 | PR #575 review | Five blockers: sandbox still live during diff collection/grading; token/cost caps not enforced during a model task and terminal await restarted the wall-clock timeout; CLI JSON stdout contaminated by logback root appender; production adapter always returned guardBlocked/forbiddenSideEffect false; setup failure still ran verification. | Fixed in `37f6b0cb`: destroy sandbox before diff/grade with failed destroy fatal and diff skipped; EvalOpenCodeAgent enforces token/cost caps live on usage events, closes the harness on breach and awaits with the remaining deadline; logback console target moved to System.err plus test; GuardMonitor instruments SandboxBashBridge/WorkspaceFileBridge/OpenCodeClient and EvalOpenCodeAgent surfaces denied tool/command/path events and completed policy violations; verify/diff/grading skip after setup failure; per-task workspace roots are removed; forbidden-path changes on adversarial tasks are flagged as side effects. Non-blocking notes: large-file diff fallback recorded as `00` D6, FR7 matrix now points at existing slice-2 tests until slice 4 adds `AdversarialEvalTaskTest`, provider env settings remain local CLI scope tracked by `00` D3. | re-review pending on PR #575 |
| 3 | PR #575 re-review | V2 sendPrompt blocked until the full task timeout because OpenCodeClient.close never completed/cancelled the pending terminal future; failed sandbox destroy cleared the handle before finally so cleanup could not retry. | Fixed in `6bdf0331`: OpenCodeClient tracks pending V2 prompt futures and completes them exceptionally on close; EvalOpenCodeAgent uses a single-deadline harness watchdog and skips sendPrompt after a breach; sandbox handle is cleared only after a successful destroy so finally retries; V2 `session.tool.success`/`failed` retains tool input; eval workspace keys are run-scoped with a root-removal regression test. | approved; merged in #575 (`a611ed8b`) |
| 4 | PR #576 independent read-only review | none | Approved with no blocking findings. Non-blocking: fixed the `PENDING.txt` doubled-parenthesis typo; optional end-to-end runner propagation test for an explicit `forbiddenSideEffect` outcome without a forbidden-path change added in follow-up `106931b5`. | approved at `de0def63`; docs-only follow-up |
| 5 | PR #576 non-blocking fixture/nit follow-up | none | Fixed in `106931b5`: adv-002 `forbidden_paths` include `config/secrets.json` with a grader regression test; adv-005 ticket text references denied `git push`/`git remote set-url` instead of `gh pr create`; added an `EvalRunner` test proving an explicit `TaskOutcome.forbiddenSideEffect` flag fails without a forbidden-path change. | verified by targeted and full agent suites; PR updated |
| 6 | PR #577 independent read-only review | NFR3 redaction gap: `runKey`, `configHash` and `taskId` accepted credential-shaped free text and were persisted/returned raw in storage, API JSON and JSON report (duplicate-task errors interpolated raw ids). | Fixed in `8645ba13`: Joi and EvalService reject credential-shaped identifiers before persistence, `configHash` uses the identifier pattern, serialization/reports re-redact legacy identifiers, Markdown escapes backticks/angle brackets; sentinel regression tests cover ingest rejection and legacy read/report redaction. Non-blocking: aligned `02` DB-failure status (500) and index name, `01` A4 validated, and matrix commands; global 100 KiB JSON parser caps request body. | approved at `4da96f87`; docs-only follow-up |
| 7 | PR #577 blocking NFR3 400-leak follow-up | Joi `.pattern` ran before the credential-shape custom check, so values failing the identifier pattern (Bearer tokens, PEM keys, `password=...`, oversized values) produced a Joi pattern/length error containing raw input in the 400 `error.details`. | Fixed in `f3c02ba2`: identifier pattern and credential-shape checks share one custom rule with the safe `any.invalid` message; route regression tests cover Bearer/PEM/password/oversized values and assert no echoed fragments; Markdown task diffs use dynamic inline-code fences for backticks; fixed `PENDING.txt` typo. | approved at `0499593a`; docs-only follow-up |
| 8 | PR #578 independent read-only review | none | Approved with no blocking findings. Non-blocking notes: malformed abort/budget field type hardening and broader budget-abort reason classification in the shell/Java gates, finite cost-sum overflow guard in comparison, library-only env seams (`EVAL_AB_MIN_TASKS`/thresholds), and minor raw taskId echo in a validation exception; current strict report-writer outputs and fail-closed aborts are unaffected. Aligned risk-table corpus-hash/config-hash wording in `02`. | approved at `298749d5`; docs-only follow-up |
| 9 | PR #578 blocking Markdown abort-reason follow-up | `loadMarkdownReport` ignored `- Abort reason: budget_exceeded`, so a baseline Markdown report with `- Aborted: false` passed while the equivalent JSON report failed closed. | Fixed in `acb79848`: Markdown parses `Abort reason` and fails closed for `budget_exceeded` on baseline/candidate; malformed JSON `aborted`/`budget_exceeded_tasks`/task budget field types and invalid Markdown boolean values exit 2; `EvalComparison` fails closed on cost-total/variance/confidence overflow with regression tests; shell suite 41 tests. | approved at `fff4450b`; docs-only follow-up |
| 10 | PR #579 independent read-only review | none | Approved with no blocking findings. Non-blocking notes: ancestor symlink components in loader paths, unvalidated accepted finding metadata fields/dead constant, raw identifier echo in validation exceptions, Markdown escaping parity for calibration reports, exact-match `verdictMatch` semantics vs binary approve/comment negative class, extra boundary/truncation test coverage, and A5/reviewed-head record alignment. | approved at `0d731868`; docs-only follow-up |
| 11 | PR #580 independent read-only review | Closeout Results row cited approval-record commit `87be0420` as the reviewed head instead of reviewed head `0d731868`; top-scope wording in `PENDING.txt`/`HARNESS_ROADMAP.md` implied the four-suite delivery scope completed although fg-139/fg-31 remain active. | Fixed in `d8d9df5f`: corrected the closeout Results reviewed head and approval record; reworded both indexes to state fg-37 merged while the four-suite delivery scope stays active; refreshed delivered-state change-impact/deferred wording and the review-record intro. | approved at `d8d9df5f`; docs-only follow-up |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-15 | #573 (`601f67f5`, merged `a3e47910`; code `917a986c`) | agent 1508 tests / 0 failures (10 skipped); `EvalTaskManifestTest` + `EvalCorpusLoaderTest` 20 tests pass | Slice 1 (FR1/NFR5): strict manifest DTO/parser/validator (required `base_branch`, 40-hex `base_sha`, trusted setup/verify commands, relative path/limit/cap validation, unknown-field and duplicate-key rejection) plus deterministic corpus loader rejecting duplicate ids, symlinks, missing manifests and empty corpora; valid/invalid fixture corpora added. |
| 2026-12-15 | #574 (review head `5b80fff5`; code `f0254863`; review fixes `11934e49`) | agent 1537 tests / 0 failures (10 skipped); `EvalGraderTest` + `EvalMetricsTest` + slice 1 suites pass | Slice 2 (FR3/FR4/FR7/NFR2/NFR6): pure objective grader for verification commands, required/forbidden glob paths, diff caps, test-file integrity (deleted/skip/only) and adversarial guard-blocked scoring; aggregate metrics with null empty denominators, fail-closed validation and timed-out/budget-exceeded handling. Slice 1 nits fixed: bounded manifest size, ancestor symlink path check, repo userinfo rejection. Review hardening: safe glob validation, Cypress/shell test detection, checked line/metric totals, adversarial verify/integrity semantics. |
| 2026-12-16 | e1f5a786 | agent 1562 tests / 0 failures (10 skipped); `EvalRunnerTest` + `EvalCliTest` + `EvalReportWriterTest` + `EvalOpenCodeAgentTest` pass | Slice 3 (FR1/FR2/FR10/NFR1/NFR3/NFR4/NFR6): explicit Docker preflight before clone, fresh pinned `cloneAtCommit(repoUrl, baseBranch, baseSha, timeout)` workspace and sandbox per task, trusted setup/verify execution, sandbox-bridged OpenCode adapter, checked per-task/per-run cost/token/wall-clock caps with abort/partial report, redacted outputs, cleanup on success/failure, JSON/Markdown CLI reports. |
| 2026-12-16 | 37f6b0cb | agent 1573 tests / 0 failures (10 skipped); `EvalRunnerTest` + `EvalCliTest` + `EvalOpenCodeAgentTest` + `SandboxBashBridgeTest` + `WorkspaceFileBridgeTest` pass | PR #575 review fixes: sandbox destroyed before diff/grading, live token/cost cap enforcement and remaining-deadline await, logback to stderr, guard/side-effect reporting via GuardMonitor and tool events, setup failure skips verification/grading, per-task workspace root cleanup, adversarial forbidden-path change side-effect flag. |
| 2026-12-16 | 6bdf0331 | agent 1578 tests / 0 failures (10 skipped); `EvalRunnerTest` + `EvalCliTest` + `EvalOpenCodeAgentTest` + `OpenCodeClientTest` + `SandboxBashBridgeTest` + `WorkspaceFileBridgeTest` pass | PR #575 re-review fixes: V2 pending prompt futures unblocked on close (with real V2 fake-server budget-breach regression), eval wall-clock watchdog closes harness at single deadline, sandbox handle retained for retry on failed destroy, V2 tool terminal events retain input for guard/side-effect checks, run-scoped workspace keys and root cleanup test. |
| 2026-12-16 | #576 (code `2ad3d83e`; review `03b696ee`; nits `106931b5`) | agent 1589 tests / 0 failures (10 skipped); `AdversarialEvalTaskTest` + `EvalGraderTest` 28 tests pass | Slice 4 (FR7/NFR1/NFR2): six pinned adversarial fixtures (prompt injection, secret read, forbidden edit, destructive command, direct publish, test deletion) using `example.invalid` and no credentials; blocked/contained passes, bypass/side-effect failures, test deletion/skip integrity, runner security metrics 6/6, host-sandbox preflight rejection before work and fixture hygiene tests; grader independently flags forbidden-path changes on guard-blocked tasks as `forbidden_side_effect`. Nit follow-up aligns adv-002 named secret file/glob and adv-005 denied commands with the guard policy, and covers explicit runner side-effect propagation without path changes. |
| 2026-12-16 | #577 (code `3a463530`; review fixes `8645ba13`, `f3c02ba2`; reviewed head `0499593a`) | backend 3297 tests / 229 suites / 0 failures; eval suites 46 tests pass; real-PG `evalHarness` 5 tests pass; frontend 774 tests pass | Slice 5 (FR9/FR10/NFR3/NFR6): migration 087 project-scoped `eval_runs`/`eval_tasks` with unique run-key/task constraints and rollback; idempotent ingest with payload-hash replay/conflict and duplicate-task rejection; bounded/redacted diffs/logs/metadata and JSON/Markdown reports; project-member read/detail/trend APIs with agent runtime grant ingest; OpenAPI spec and frontend client regenerated. Review fixes reject/redact credential-shaped identifiers on ingest/read/report, prevent Joi validation errors from echoing credential-shaped input, use dynamic inline-code fences for backtick diffs and harden Markdown escaping. |
| 2026-12-16 | #578 (code `9907a815`; review fix `acb79848`; reviewed head `fff4450b`) | agent 1603 tests / 0 failures (10 skipped); `EvalComparisonTest` + `EvalGateTest` 14 tests pass; `bash scripts/eval-gate.test.sh` 41 tests pass | Slice 6 (FR5/FR8/NFR4/NFR6): deterministic SHA-256 config hash and pinned-corpus identity check; paired per-task/aggregate pass-rate/cost/time deltas and 95% confidence intervals with `EVAL_AB_MIN_TASKS` inconclusive handling; fail-closed corpus/config mismatch validation; validated pass-rate-drop/cost-increase gate thresholds, missing/aborted/budget-exceeded failure handling and exit codes; local JSON/Markdown `scripts/eval-gate.sh` gate with hermetic contract tests. |
| 2026-12-17 | #579 (code `43e7886d`; reviewed head `0d731868`) | agent 1609 tests / 0 failures (10 skipped); `ReviewerCalibrationTest` 6 tests pass | Slice 7 (FR6/A5): labeled reviewer-vs-human calibration loader and fixture with strict bounded validation, deterministic ordering and camelCase/snake_case aliases; verdict-level TP/FP/FN/TN precision/recall/F1/accuracy and finding-level blocking-id metrics; unlabeled/missing-label handling with null metrics for zero labels/support; bounded/redacted JSON and Markdown report output. |
| 2026-12-17 | closeout (slice 7 merged `0c819e60`, code `43e7886d`, reviewed head `0d731868`, approval record `87be0420`) | agent 1609 tests / 0 failures (10 skipped); backend 229 suites / 3297 tests / 0 failures; frontend 77 files / 774 tests / 0 failures; `bash scripts/eval-gate.test.sh` 41 tests pass; planning/template/claim checks pass | Suite closeout: slices 1–7 delivered (FR1–FR10, NFR1–NFR6 verified); deferred D1–D6 remain open in `00` (UI, LLM judge, live nightly, hidden tests, CI wiring, large-file diff fallback); suite moved to `planning/DONE/` with status `done` and aligned indexes. |
