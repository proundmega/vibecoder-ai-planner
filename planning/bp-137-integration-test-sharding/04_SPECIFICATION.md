# 04 — Execution Spec (bp-137-integration-test-sharding)

Optional, execution-time only. Use when an implementation agent needs exact
file operations. This file makes operations exact; it does **not** restate
`01`, `02` or `03`. After execution, the code and tests are authoritative — do
not keep editing this spec to match the code.

**Generated from:** `01_ARCHITECT_REQUIREMENT.md`,
`02_ARCHITECT_DESIGN.md`, `03_ARCHITECT_IMPLEMENTATION.md`
**Target agent:** implementation agent (CI/infra)
**Requirement IDs covered:** FR1–FR7, NFR1–NFR7

## Test-first requirement

Create `backend/integration-test/run_sharding.test.sh` with the case names and
stub assertions **before** changing `run.sh`. The shell test must fail while
the modes are missing, then pass after the implementation. The red run may take
the legacy full path because the old `run.sh` ignores the new flags; fake
`npx`, `docker` and `curl` in `$TMP/bin` keep that run hermetic (no real
Docker/Postgres). The Jenkins stage is verified by a branch build; the pilot
data goes in `03` Results.

## File operations

The agent must not create, modify or delete a file that is not listed here.

### CREATE `backend/integration-test/run_sharding.test.sh`

**Structure (exact):**

```bash
#!/usr/bin/env bash
# bp-137 shell regression test for integration-test/run.sh modes.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# fake npx records its arguments and exits 0
mkdir -p "$TMP/bin"
cat > "$TMP/bin/npx" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$NPX_ARGS"
exit 0
FAKE
chmod +x "$TMP/bin/npx"

# Keep the pre-implementation red run hermetic: the old run.sh ignores the new
# flags and may take the full legacy path.
for tool in docker curl; do
  cat > "$TMP/bin/$tool" <<'FAKE'
#!/usr/bin/env bash
exit 0
FAKE
  chmod +x "$TMP/bin/$tool"
done

run_with_fake_npx() {
  PATH="$TMP/bin:$PATH" NPX_ARGS="$TMP/npx.args" \
    bash "$ROOT/integration-test/run.sh" "$@"
}

# FR3: --jest-shard 1/4 runs only Jest with --shard=1/4
: > "$TMP/npx.args"
run_with_fake_npx --jest-shard 1/4
grep -qx -- '--shard=1/4' "$TMP/npx.args"
grep -qx -- '--config' "$TMP/npx.args"
grep -qx -- 'jest.integration.config.js' "$TMP/npx.args"

# FR3/NFR7: parse-only checks for the legacy modes (no Docker/DB).
expect_parse() {
  local expected="$1"; shift
  local out
  out=$(PATH="$TMP/bin:$PATH" RUN_SH_TEST=1 bash "$ROOT/integration-test/run.sh" "$@" 2>&1)
  [ "$out" = "$expected" ] || {
    echo "FAIL: expected [$expected], got [$out]" >&2
    exit 1
  }
}
expect_parse 'MODE=full SKIP_START=true VERBOSE=false SHARD=' --only
expect_parse 'MODE=full SKIP_START=false VERBOSE=true SHARD=' --verbose
expect_parse 'MODE=full SKIP_START=true VERBOSE=true SHARD=' --only --verbose
expect_parse 'MODE=curl-only SKIP_START=true VERBOSE=false SHARD=' --curl-only
expect_parse 'MODE=jest-shard SKIP_START=true VERBOSE=false SHARD=1/4' --jest-shard 1/4

# FR3: unknown arguments exit exactly 2
set +e
PATH="$TMP/bin:$PATH" RUN_SH_TEST=1 bash "$ROOT/integration-test/run.sh" --bogus >/dev/null 2>&1
code=$?
set -e
[ "$code" -eq 2 ] || {
  echo "FAIL: unknown argument exit $code, expected 2" >&2
  exit 1
}

# FR3: invalid shard arguments exit exactly 2
for arg in 0/4 5/4 1/0 1 x/y; do
  set +e
  run_with_fake_npx --jest-shard "$arg" >/dev/null 2>&1
  code=$?
  set -e
  [ "$code" -eq 2 ] || {
    echo "FAIL: --jest-shard $arg exit $code, expected 2" >&2
    exit 1
  }
done

echo "run_sharding.test.sh: PASS"
```

The test must not require Docker, Postgres, `jq` beyond the repo's normal
tooling, or the `helpers.sh` dependencies. `run.sh` must keep its `command -v
jq` check satisfied in the test environment.

### MODIFY `backend/integration-test/run.sh`

- Replace the single `$1` check in `main()` with a loop over all arguments:
  - `--only` → assume the stack is up (keep the current `skip_start`).
  - `--verbose` → keep the debug output.
  - `--jest-shard i/n` → validate positive integers and `i <= n`; set
    `MODE=jest-shard` and `SHARD=i/n`; on invalid input print
    `ERROR: --jest-shard expects i/n (i <= n)` and exit 2.
  - `--curl-only` → set `MODE=curl-only`.
  - Any unknown argument → print an error and exit 2.
- Keep the existing `skip_start` as `SKIP_START`: true for `--only`,
  `--curl-only` and `--jest-shard` (they assume the stack/DB), false for a full
  run without `--only`. The `RUN_SH_TEST` output uses it.
- After parsing, add a test-only hook: if `RUN_SH_TEST=1`, print exactly
  `MODE=<mode> SKIP_START=<true|false> VERBOSE=<true|false> SHARD=<i/n or empty>`
  and exit 0 before any Docker/DB/curl call. The shell test uses this to verify
  the `--only`/`--verbose`/`--curl-only` parse without a stack.
- In `MODE=jest-shard`, print `Integration shard $SHARD (db=${DATABASE_URL##*/})`
  before `run_jest`; never print the full URL (it contains the test password).
- Factor the existing Jest block (currently `OUTPUT=$(npx jest ...)` around
  line 98) into `run_jest()`:
  - takes an optional shard string;
  - runs `npx jest --config jest.integration.config.js --verbose` plus
    `--shard="$shard"` when non-empty;
  - preserves the existing `forceExit` false-positive handling and returns
    non-zero on a real failure.
- Factor the post-Jest block (`seed_user` + the `suites/*.test.sh` loop) into
  `run_curl_suite()`.
- Dispatch:
  - `MODE=jest-shard`: `run_jest "$SHARD"`; do **not** run helper tests,
    `wait_for_api`, `clean_db`, `seed_user` or the curl suites.
  - `MODE=curl-only`: `wait_for_api`, `clean_db`, `wait_for_api`,
    `run_curl_suite`; do **not** run Jest or helper tests.
  - full/`--only`: keep the current order: helper tests, optional stack start,
    `wait_for_api`, `clean_db`, `wait_for_api`, `run_jest` (no shard),
    `run_curl_suite`.
- Preserve the existing second `wait_for_api` after `clean_db` (the current
  script has `wait_for_api; clean_db; wait_for_api`); do not drop it.
- Keep `export INTEGRATION_TESTS=1` and the existing `ROOT`, `BASE`, retry and
  dependency checks.
- Do not change `maxWorkers`, `setup.js` or the curl suites.

### MODIFY `Jenkinsfile`

- Add a parameter:
  ```groovy
  string(name: 'INTEGRATION_SHARDS', defaultValue: '4',
      description: 'Integration test shards (empty/4 default, 1, 2 or 4); 2 for the 10-way fallback')
  ```
- In `stage('Integration Tests')`, after the stack is healthy and the
  long-lived `test` container is up:
  1. Resolve an empty/unset `INTEGRATION_SHARDS` to `4`
     (`(params.INTEGRATION_SHARDS ?: '4').trim()`), then validate `1`, `2` or
     `4`; otherwise `error(...)`.
  2. Create `vibecode_shard_1..N` idempotently with
     `docker compose exec -T postgres psql -U postgres -tAc ...` +
     `createdb -U postgres vibecode_shard_$i`.
  3. Run `helpers_unit.test.sh` once in the long-lived `test` container.
  4. Build a Groovy map of `N` parallel branches. Use `def idx = i` inside the
     loop, echo `Integration shard ${idx}/${shardCount} (vibecode_shard_${idx})`,
     and run:
     ```groovy
     DOCKER_HOST=$DOCKER_HOST docker compose -f $DOCKER_COMPOSE_FILE -f docker-compose.test.yml \
       run --rm -T \
       -e DATABASE_URL=postgresql://postgres:${POSTGRES_PASSWORD}@postgres:5432/vibecode_shard_${idx} \
       test bash integration-test/run.sh --jest-shard ${idx}/${shardCount}
     ```
  5. `parallel shards`.
  6. Run the curl suite once against the long-lived test container:
     ```groovy
     DOCKER_HOST=$DOCKER_HOST docker compose -f $DOCKER_COMPOSE_FILE -f docker-compose.test.yml \
       exec -T test bash integration-test/run.sh --curl-only
     ```

`docker compose run` is verified to apply the test service's
`deploy.resources.limits` to the one-off containers. `docker inspect` the first
shard and confirm `NanoCpus=1000000000`, `Memory=536870912`; if it fails, stop
and record a blocked deviation. Do not change `docker-compose.test.yml` in this
ticket.
- Remove the old single `docker compose exec -T test ... run.sh --only` at the
  end of the stage; keep `test up -d`, the diagnostics, the health wait and the
  existing post cleanup/timeout.
- Do not change the `Fleet Clean Cut` stage, the `CI_SMOKE_FAIL` parameter or
  the agent/tool configuration.

### MODIFY `PENDING.txt`

The planning PR already added the `bp-137` row. Update that existing row; do
not add a second row. Keep the `Planned` label until implementation moves it:

```markdown
| **bp-137** | `bp-137-integration-test-sharding` | P2 | **Planned** — shard the Jenkins Integration Tests stage across 4 one-off test containers and 4 ephemeral Postgres databases (default 4, `INTEGRATION_SHARDS` 1/2/4); keep 1 CPU / 512 MB per shard; run the curl suite once; pilot 1/5/10 on the Z440. |
```

### NO CHANGE

- `docker-compose.test.yml` — keep the source `deploy.resources.limits`
  (`cpus: '1.0'`, `memory: 512M`); `docker compose config` normalizes to
  `cpus: 1`, `memory: "536870912"`.
- `backend/jest.integration.config.js` — keep `maxWorkers: 1`.
- `backend/src/__tests__/integration/setup.js` — migrations already follow
  `DATABASE_URL`.
- `backend/integration-test/suites/*.test.sh` — curl suites stay serial.
- Product backend/frontend/agent code, `Jenkinsfile.cleanup`, the Jenkins
  controller/node configuration and `planning/bp-137…/00`–`02`/`04`–`05`.

## Test expectations

Each case is tagged with the requirement it proves.

```
✓ [FR3][shard] --jest-shard 1/4 → npx jest --config jest.integration.config.js --verbose --shard=1/4; no curl
✓ [FR3][invalid] --jest-shard 0/4, 5/4, 1/0, 1, x/y → exit exactly 2
✓ [FR3][unknown] --bogus → exit exactly 2
✓ [FR3][only-parse] --only → RUN_SH_TEST prints MODE=full SKIP_START=true VERBOSE=false SHARD=
✓ [FR3][verbose-parse] --verbose → RUN_SH_TEST prints MODE=full SKIP_START=false VERBOSE=true SHARD=
✓ [FR3][legacy-parse] --only --verbose → RUN_SH_TEST prints MODE=full SKIP_START=true VERBOSE=true SHARD=
✓ [FR3][curl-parse] --curl-only → RUN_SH_TEST prints MODE=curl-only SKIP_START=true VERBOSE=false SHARD=
✓ [FR3][legacy-smoke] --only → helper/Jest/curl path unchanged (local stack smoke)
✓ [FR3][curl] --curl-only → no Jest; wait/clean/seed/curl path (Jenkins build)
✓ [FR2][param] INTEGRATION_SHARDS empty → 4; 3 → Jenkins fails before tests
✓ [FR1][sync] INTEGRATION_SHARDS=4 → 4 DBs, 4 shard branches, 37 passed + 1 skipped suites / 311 passed + 1 skipped tests
✓ [FR4][db] each shard log shows vibecode_shard_<i>; no shard uses vibecode
✓ [FR5][limits] docker compose config + docker inspect a one-off → deploy.resources.limits.cpus: 1 / memory: "536870912"; NanoCpus=1000000000 / Memory=536870912
✓ [FR6][once] one helpers_unit and one --curl-only invocation
✓ [FR7][failure] one shard's forced failure fails the stage and cleans up
✓ [NFR1][perf] 1/5/10 benchmark recorded in 03 Results
✓ [NFR2][repeat] two 4-shard runs pass with the same 37 passed + 1 skipped / 311 passed + 1 skipped totals
✓ [NFR3][resource] no OOM/exit 137; docker stats under 512M
✓ [NFR4][rollback] INTEGRATION_SHARDS=1 passes; revert restores single shard
✓ [NFR5][security] no new secret/production DB; existing docker.sock boundary
✓ [NFR6][logs] shard count/index/DB/result visible per branch
✓ [NFR7][compat] bash -n; RUN_SH_TEST parses --only/--verbose; local legacy smoke
```

## Edge cases

| Case | Expected behaviour |
|---|---|
| `INTEGRATION_SHARDS` empty | Use 4 (default). |
| `INTEGRATION_SHARDS=3` | Fail before creating DBs/tests with a clear message. |
| One shard fails | Stage fails; the failing shard is named; post cleanup runs; no false green. |
| 512 MB OOM | Shard exits 137; reduce to 2 shards or record the gap; do not silently raise the limit. |
| Compose `run` does not apply the limits | `docker inspect` shows no NanoCpus/Memory cap; stop and record a blocked deviation; `docker-compose.test.yml` is not changed in this ticket. |
| A shard DB already exists (retry) | Idempotent `SELECT 1`/`createdb`; do not drop a live shard DB. |
| Build aborted during a shard | `--rm` and `docker compose down -v`/bp-135 cleanup remove only the build-scoped resources. |
| `--jest-shard 1/4` outside Jenkins | Runs Jest only; the caller must provide `DATABASE_URL` and a migrated DB. |
| `--curl-only` outside Jenkins | Uses the main `vibecode` DB and the running API; no Jest. |

## Review notes

Every requirement appears in the test expectations; the agent must not create,
modify or delete a file outside this list; record evidence and findings in
`03`. Do not change the 512 MB limit, `maxWorkers`, the integration tests or
the curl suites.

## Patterns to follow

- `backend/integration-test/run.sh` — existing `--only`/`--verbose` and
  `forceExit` handling.
- `backend/integration-test/helpers_unit.test.sh` — shell test style.
- `Jenkinsfile` Integration stage / `parallel` usage and the bp-135 cleanup
  labels.
- Repo-wide rules: `planning/ENGINEERING_STANDARDS.md`.

## Files NOT to change

- `docker-compose.test.yml` — user decision: keep the source 1 CPU / 512 MB
  `deploy.resources.limits`; `docker compose config` normalizes the values.
- `backend/jest.integration.config.js` — sharding is at container level.
- `backend/src/__tests__/integration/setup.js` — already per `DATABASE_URL`.
- `backend/integration-test/suites/*.test.sh` — curl suite stays serial.
- Product backend/frontend/agent code; `Jenkinsfile.cleanup`; node/label
  configuration.
- `planning/bp-137…/00`–`02`, `04`, `05` — planning docs are authoritative;
  update only `03` Results and the review record after the pilot.
