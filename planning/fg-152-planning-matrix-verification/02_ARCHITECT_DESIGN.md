# 02 — Design (fg-152)

## Current state

- `planning/lib/planning.js` provides `read`, `frontmatter`,
  `collectRequirements`, `section`, `sectionTable`, `splitRow`.
- `planning/check-planning.js` checks suite structure, status, matrix coverage
  and Results placeholders; `check-templates.js` checks templates;
  `check-claims.js` checks claims/index labels/evidence paths/matrix coverage.
  None executes matrix `Command` cells or verifies test-file/requirement-ID
  presence in tests.
- `scripts/verify-local.sh` runs layer checks (`--quick`, `--coverage`,
  `--agent`) but has no suite-matrix option. Jenkins runs planning check tests
  in the docs-only path.

## Design

### CLI `planning/verify-matrix.js`
- Args: `--suite <id|path>` or `--dir <path>` (default resolves suite under
  `planning/` or `planning/DONE/`), `--root <dir>` (fixture tests), `--dry-run`
  (parse/preflight only; never execute), `--json`, `--timeout <seconds>`
  (default 300, bounded 1..3600), `--help`.
- Parse `03_ARCHITECT_IMPLEMENTATION.md` `## Verification matrix` table using
  existing `sectionTable`/`splitRow`. Columns: Req, Layer, Test file, Test case,
  Command. For each row:
  - `req` must match `FR*\d+|NFR*\d+`.
  - `commands`: extract backticked inline spans (`...`) from Command cell;
    only spans that look like command tokens (`cd `, `node `, `npm `, `npx `,
    `bash `, `mvn `) are considered; prose outside spans (e.g. `+ live`) is
    ignored. If no command spans: fail closed with row-line error.
  - `testFiles`: extract backticked path tokens from Test file cell that look
    like repo paths (contain `/` or end in test extensions); raw cell tokens
    also handled. Preflight: if path exists? For fixture root path checks; if a
    path contains `*` glob, expand within root; then every existing test file
    must include requirement ID text (case-sensitive token, e.g. `FR1`) OR
    matching test fixture; if no test files exist and cell is prose/`n/a`, skip
    warning. For our suites, paths may be `path/to/file.test.js` with no root
    prefix relative repo root; resolve relative `<root>`.
- Command safety parser:
  - Accept optional leading `cd <dir> && ` once; `<dir>` must be repo-relative
    safe segment(s) `[A-Za-z0-9._/-]+`, must stay within root, no `..`, no
    absolute; then core command.
  - Allowed core argv patterns:
    - `npm test` optionally with args (`--`, paths, flags) -> `[npm, test, ...]`
    - `npx jest`/`npx vitest` with args (only safe tokens `[A-Za-z0-9_./=:@,-]+`, no `;|&><\`$()` etc)
    - `node --test ...` / `node planning/...` with safe tokens
    - `bash scripts/...[: args]` (script path under scripts/ or repo test .sh? allow `scripts/...`)
    - `mvn ...`? maybe allow `mvn` with safe tokens but Java tests heavy; could allow `mvn test`/`mvn -q ...`.
  - Reject shell metacharacters anywhere outside safe token pattern; no pipes,
    redirection, command substitution, env assignment, glob? Shell glob for test
    paths rarely used; reject glob metacharacters in commands; allow `--run`.
  - Execute via `child_process.spawn(argv[0], argv.slice(1), { cwd, shell: false, timeout, stdio: ['ignore','pipe','pipe'], env: safeEnv })`; kill on timeout; cap captured output; on failure include last bounded lines. Do not inherit shell.
- Static preflight:
  - `testFiles` extraction from Test file column; require files exist for concrete paths (for fixture root; if relative to root). For each requirement, require ID appears as word in at least one existing referenced test file; if no concrete file paths (e.g. docs/`n/a`), warn skip. For rows where test file is described with prose but includes backticked file, parse.
  - Since some existing suites list test file paths and IDs in tests; verify script will be run on fg-151/fg-152 and maybe fixture. If existing suites fail strict preflight, that's okay script is opt-in; but our own suites must pass.
- Output:
  - Human summary rows with req, status (`pass`/`fail`/`skipped` dry-run), command count, duration; final `verify-matrix: N passed, M failed`.
  - JSON `{suite, root, dryRun, requirements:[{req, commands:[{command, cwd, argv?, status, exitCode, durationMs, stdoutTail, stderrTail}], testFiles, preflight}], summary:{...}}`.
  - Exit 0 only if preflight and all commands pass (dry-run returns 0 if parse/preflight pass).

### Integration
- `scripts/verify-local.sh`: add `--matrix <suite>` option; reject combining with `--quick`/`--coverage`/`--agent`? Allow `--matrix` standalone; run `node planning/verify-matrix.js --suite "$SUITE"`; update usage/help and README/AGENTS docs. Update `scripts/verify-local.sh` tests if exist (check).
- `Jenkinsfile` planning stages: add `sh 'node --test planning/verify-matrix.test.js'` after check-claims tests in both docs-only and full checks? Need inspect Jenkinsfile lines 80-100 and full stage planning check; add in planning check stage.
- `planning/README.md` and root `AGENTS.md` (Allowed docs path? AGENTS changes trigger full pipeline normally; that's fine) document `node planning/verify-matrix.js --suite fg-xxx` and safe allowlist.

## Failure modes and recovery

| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Malicious/unsupported doc command | Token contains `;`, `&&` extra, `$()`, pipe/redirection, unknown bin, `..` cwd | Reject before spawn; fail closed with row/line | Use allowlisted command / update allowlist consciously |
| Matrix command hangs | Timeout exceeded | Child killed (`SIGKILL`), row failed with timeout detail | Raise `--timeout` or fix test |
| Missing test file/requirement evidence | Preflight path missing or requirement ID absent | Fail before executing commands | Fix matrix/docs/tests |
| JSON parse/table malformed | `sectionTable` no rows or malformed row | Fail with clear message | Fix `03` table |
| Output too large/secrets | Child output cap/bounded tails | Only last bounded lines included; no full environment dump | Inspect locally with command |

## Security considerations

- Planning Markdown can be untrusted in the coding harness; never pass doc text
  to a shell (`shell: false`), allowlist executable/argument shapes, reject
  shell metacharacters/absolute/traversal cwd, strip environment to minimal
  `PATH/HOME/NODE_ENV` plus existing required tool vars? Use `process.env`
  filtered? Node/npm may need PATH/HOME; retain PATH/HOME/NODE_ENV and maybe
  NVM? `npm`/`node` resolved via PATH; avoid passing secrets? Existing env might
  contain secrets (harness sanitizes child env; script invoked by user). To be
  safe pass only `PATH`, `HOME`, `NODE_ENV`, `TMPDIR`, `CI`, maybe `JAVA_HOME`
  for mvn; don't print env. No network calls in runner itself; child tests could
  access network but allowlist is trusted local test commands.
- `--dry-run` never spawns commands.
- Timeout bounded max 3600s and output cap 64 KiB; no secret output by runner
  (though test output could contain; tail only).

## Review focus

- Allowlist bypasses (metacharacters, env assignments, path traversal, extra
  `&&`), shell-free spawn, timeout kill, preflight correctness, JSON/human
  output, existing verify-local option interactions, docs/CI assertions.

## Rollout

Add script/tests/docs/verify-local option/Jenkins planning test. Run
`node --test planning/verify-matrix.test.js` and a fixture suite; run existing
planning checks and `scripts/verify-local.sh --help`. Rollback removes script,
option/docs/tests; no data migration.
