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
| 0 | Independent implementation review | pending | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | Planned; not run |
