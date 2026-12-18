# 01 — Requirements (fg-152)

## Problem

`planning/check-claims.js` verifies matrix coverage and document structure but
does not execute the commands listed in a suite's verification matrix or check
that referenced test files exist/contain requirement IDs. Agents currently do
that manually in chat, so results are not reproducible from the repo.

## Goals and non-goals

**Goals:** provide a deterministic Node CLI to parse a suite's `03` verification
matrix, preflight referenced test files/requirement IDs, run allowlisted local
commands safely (`shell: false`, timeout, explicit cwd), optionally report JSON,
and integrate it with `scripts/verify-local.sh` and CI planning tests.

**Non-goals:** running arbitrary shell text from docs, executing live/network
or credential-dependent commands automatically (`00` D2), replacing agent/human
judgment about test quality, or auto-enforcing every suite in Jenkins (`00` D4).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Existing canonical matrix rows put runnable commands in backticked inline spans in the `Command` column; prose like `+ live` is not a shell command. | Parser needs a different extraction rule. | Sample matrices in `planning/fg-*` and parser fixtures. | validated |
| A2 | Local Node/npm/npx/node --test/bash script commands are the safe runnable set for this repo. | Allowlist too narrow for some suites; reject with clear message. | `planning/ENGINEERING_STANDARDS.md` command table, scripts and allowlist tests. | validated |
| A3 | Matrix execution is opt-in per suite rather than automatically running all matrices in every PR. | CI runtime may grow; keep explicit opts. | `scripts/verify-local.sh` existing options. | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Add `planning/verify-matrix.js` CLI: parse a suite's `03` Verification matrix into requirement rows/commands; support `--suite/--dir`, `--dry-run`, `--json`, `--timeout`, `--root`; extract only inline-code command spans; run allowlisted local commands with `shell: false` and cwd derived from leading `cd <dir> &&`; fail closed on empty/malformed/unallowlisted commands; report per-row pass/fail/exit code/duration. | Node tests with fixture suites/commands assert parsing, allowlist rejection, shell-metachar rejection, success/failure/timeout, JSON shape, dry-run, and exit code; real run passes on a temporary fixture. |
| FR2 | Static preflight: verify test file paths referenced in the matrix exist and each requirement ID appears in its referenced test file(s) (when concrete paths are listed), failing closed before execution on missing paths/IDs; report warnings/skips for non-path note cells. | Fixture tests cover existing/missing test files, requirement-ID present/missing, multiple files, and `n/a`/prose cells; real suite preflight passes. |
| FR3 | Integrate the runner into developer/CI docs and scripts: add `scripts/verify-local.sh --matrix <suite>` that invokes the Node CLI, document usage/security in `planning/README.md`/`AGENTS.md`, and run `node --test planning/verify-matrix.test.js` in the Jenkins planning stage. | Shell/help tests pass; `bash scripts/verify-local.sh --help` documents `--matrix`; Jenkinsfile/planning docs contain assertions/tests; planning checks pass. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Security: never evaluate doc-provided shell text; reject metacharacters/unknown binaries/absolute/path traversal output; run with fixed environment and bounded timeout; do not print secrets or full untrusted env; no network calls by the runner itself. | Unit tests assert rejection of `;`, `&&` beyond cwd prefix, `$()`, backticks, pipes, redirection, unknown commands, missing dirs and timeout kill; output is bounded/safe. |
| NFR2 | Determinism/compatibility: Node 24-compatible, no new npm deps, does not alter existing planning/check scripts' semantics, and full existing planning tests plus backend/frontend smoke remain green. | `node planning/check-planning.js`, `check-templates.js`, `check-claims.js`, `node --test planning/*.test.js`, and verify-matrix tests pass. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | None. | — |
| Database/migrations | None. | — |
| Frontend | None. | — |
| Agent/harness | Optional use in `HARNESS_VERIFY_COMMANDS`/developer flow; no Java change. | docs + script |
| Permissions/auth | No new permissions; allowlisted local commands only. | unit tests |
| Background jobs/external calls | None beyond requested local test commands. | unit tests |
| Downstream tickets | Enables CI matrix execution (`00` D4) and structured manifest (`D1`). | follow-ups |
| Rollback | Remove script/option/docs/tests; no schema rollback. | git revert |

## Out of scope

- Structured manifest, automatic untrusted/live command execution, remote
  Results SHA verification and mandatory Jenkins suite-matrix runs (`00` D1–D4).

## Dependencies

- Depends on: `fg-48` (planning parsers/check-claims), `fg-49`/`fg-50`
  (template/placeholder hygiene), `fg-51` (requirement traceability semantics).
- Blocks: reproducible per-suite verification runs.
