# 03 — Implementation (fg-152)

## Plan

1. Add `planning/verify-matrix.js` with safe parser/preflight/allowlisted
   runner and JSON/dry-run output; add fixture-driven Node tests — verify
   `node --test planning/verify-matrix.test.js`.
2. Integrate `--matrix <suite>` into `scripts/verify-local.sh`, document usage
   and security in `planning/README.md`/`AGENTS.md`, and add the Node test to
   Jenkins planning checks — verify shell/help tests and planning checks.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `planning/verify-matrix.js` | CREATE | Safe matrix parser, static preflight, allowlisted runner and JSON report. |
| `planning/verify-matrix.test.js` | CREATE | FR1–FR3/NFR1–NFR2 fixture/security/timeout/CLI tests. |
| `scripts/verify-local.sh` | MODIFY | Add `--matrix <suite>` option and help. |
| `Jenkinsfile` | MODIFY | Run `node --test planning/verify-matrix.test.js` in planning checks. |
| `planning/README.md`, `AGENTS.md` | MODIFY | Document suite-matrix verification command/security and option. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Node CLI unit | `planning/verify-matrix.test.js` | Parse fixture matrix, dry-run/JSON, run allowlisted success/failure/timeout, reject empty/malformed/unsupported commands | `node --test planning/verify-matrix.test.js` |
| FR2 | Node CLI unit | `planning/verify-matrix.test.js` | Existing/missing test files, requirement IDs present/missing, multiple files, prose/`n/a` cells | `node --test planning/verify-matrix.test.js` |
| FR3 | Shell + docs/CI | `planning/verify-matrix.test.js`, `scripts/verify-local.sh` help; Jenkinsfile/docs assertions | `--matrix` option documented/invoked, help output, Jenkins planning test and docs references | `node --test planning/verify-matrix.test.js` |
| NFR1 | Node CLI unit | `planning/verify-matrix.test.js` | Reject shell metacharacters/unknown commands/path traversal; shell-free spawn; timeout kill; bounded output | `node --test planning/verify-matrix.test.js` |
| NFR2 | Planning suite | `planning/verify-matrix.test.js` + existing planning checks | No deps/new semantics break; planning checks and existing planning tests pass | `node --test planning/verify-matrix.test.js planning/check-claims.test.js planning/check-planning.test.js` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent implementation review | 5 blocking: flag `--x=/abs`/`--x=../` and broad runner args bypass allowlists; symlink test-file/suite escapes; timeout did not kill descendants/settle; raw/glob test paths silently skipped; unsupported command spans ignored beside runnable spans | Fixed in `191d307e` with strict runner/path allowlists, realpath containment, detached process-group kill + immediate settle, raw/glob preflight (safe in-root expansion/unsupported rejection), and all-span command parsing with regression tests | Re-reviewed: no blocking except node/bash script path realpath gap |
| 1 | Re-review | 1 blocking: `node <script>` and `bash scripts/<file>.sh` executed paths were not realpath-contained (symlink escape) | Fixed in `bda8d297` by adding executed script paths to path containment checks; regression tests for both symlink escapes; `4e3f64a1` aligns allowlist docs/early report shape | Re-reviewed: no blocking findings |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-18 | `4e3f64a1` | `node --test` planning 69 tests; `node planning/verify-matrix.js --suite fg-152` 5 passed; backend `npm test` 244 suites / 3422 tests after OpenAPI spec sync PR #601; backend lint 0 errors; frontend 82 files / 803 tests + typecheck/build; verify-local-agent 30 passed; credential hygiene clean; planning checks passed | Implementation PR #600 in review; tests passed |
| 2026-12-30 | `6a2ff4ba` | Merge evidence: PR #600 merged as `6a2ff4ba`; existing verification evidence above retained; no new test run recorded | Merged (PR #600); suite moved to `DONE/` and index labels reconciled |
