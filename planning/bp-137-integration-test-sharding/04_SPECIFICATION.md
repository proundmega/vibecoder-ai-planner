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
the modes are missing, then pass after the implementation. The Jenkins stage is
verified by a branch build; the pilot data goes in `03` Results.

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

# FR3: invalid shard arguments exit 2
for arg in 0/4 5/4 1/0 1 x/y; do
  if run_with_fake_npx --jest-shard "$arg" >/dev/null 2>&1; then
    echo "FAIL: --jest-shard $arg should fail" >&2
    exit 1
  fi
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
  - `MODE=curl-only`: `wait_for_api`, `clean_db`, `run_curl_suite`; do **not**
    run Jest or helper tests.
  - full/`--only`: keep the current order: helper tests, optional stack start,
    `wait_for_api`, `clean_db`, `run_jest` (no shard), `run_curl_suite`.
- Keep `export INTEGRATION_TESTS=1` and the existing `ROOT`, `BASE`, retry and
  dependency checks.
- Do not change `maxWorkers`, `setup.js` or the curl suites.

### MODIFY `Jenkinsfile`

- Add a parameter:
  ```groovy
  string(name: 'INTEGRATION_SHARDS', defaultValue: '4',
      description: 'Integration test shards (1, 2 or 4); 4 default, 2 for the 10-way fallback')
  ```
- In `stage('Integration Tests')`, after the stack is healthy and the
  long-lived `test` container is up:
  1. Validate `INTEGRATION_SHARDS` is `1`, `2` or `4`; otherwise `error(...)`.
  2. Create `vibecode_shard_1..N` idempotently with
     `docker compose exec -T postgres psql -U postgres -tAc ...` +
     `createdb -U postgres vibecode_shard_$i`.
  3. Run `helpers_unit.test.sh` once in the long-lived `test` container.
  4. Build a Groovy map of `N` parallel branches. Use `def idx = i` inside the
     loop and run:
     ```groovy
     DOCKER_HOST=$DOCKER_HOST docker compose -f $DOCKER_COMPOSE_FILE -f docker-compose.test.yml \
       run --rm -T \
       -e DATABASE_URL=postgresql://postgres:${POSTGRES_PASSWORD}@postgres:5432/vibecode_shard_${idx} \
       test bash integration-test/run.sh --jest-shard ${idx}/${shardCount}
     ```
  5. `parallel shards`.
  6. Run `test bash integration-test/run.sh --curl-only` once.

Before trusting the resource envelope, `docker inspect` the first one-off shard
container and confirm `NanoCpus=1000000000`, `Memory=536870912`. If Compose's
`deploy.resources.limits` is not applied to `run`, stop and use a dedicated
shard service or explicit limits; do not run four uncapped shards.
- Remove the old single `docker compose exec -T test ... run.sh --only` at the
  end of the stage; keep `test up -d`, the diagnostics, the health wait and the
  existing post cleanup/timeout.
- Do not change the `Fleet Clean Cut` stage, the `CI_SMOKE_FAIL` parameter or
  the agent/tool configuration.

### MODIFY `PENDING.txt`

Add one row after bp-136:

```markdown
| **bp-137** | `bp-137-integration-test-sharding` | P2 | **Planned** — shard the Jenkins Integration Tests stage across 4 one-off test containers and 4 ephemeral Postgres databases (default 4, `INTEGRATION_SHARDS` 1/2/4); keep 1 CPU / 512 MB per shard; run the curl suite once; pilot 1/5/10 on the Z440. |
```

### NO CHANGE

- `docker-compose.test.yml` — keep `cpus: '1.0'` and `memory: 512M`.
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
✓ [FR3][invalid] --jest-shard 0/4, 5/4, 1/0, 1, x/y → exit 2
✓ [FR3][legacy] --only → helper/Jest/curl path unchanged (stub/source)
✓ [FR3][curl] --curl-only → no Jest; wait/clean/seed/curl path (Jenkins build)
✓ [FR2][param] INTEGRATION_SHARDS=3 → Jenkins fails before tests
✓ [FR1][sync] INTEGRATION_SHARDS=4 → 4 DBs, 4 shard branches, 37 suites / 312 tests / 1 skip
✓ [FR4][db] each shard log shows vibecode_shard_<i>; no shard uses vibecode
✓ [FR5][limits] docker compose config + docker inspect a one-off → cpus 1.0 / memory 512M
✓ [FR6][once] one helpers_unit and one --curl-only invocation
✓ [FR7][failure] one shard's forced failure fails the stage and cleans up
✓ [NFR1][perf] 1/5/10 benchmark recorded in 03 Results
✓ [NFR2][repeat] two 4-shard runs pass with the same totals
✓ [NFR3][resource] no OOM/exit 137; docker stats under 512M
✓ [NFR4][rollback] INTEGRATION_SHARDS=1 passes; revert restores single shard
✓ [NFR5][security] no new secret/production DB; existing docker.sock boundary
✓ [NFR6][logs] shard count/index/DB/result visible per branch
✓ [NFR7][compat] bash -n and --only/--verbose unchanged
```

## Edge cases

| Case | Expected behaviour |
|---|---|
| `INTEGRATION_SHARDS` empty | Use 4 (default). |
| `INTEGRATION_SHARDS=3` | Fail before creating DBs/tests with a clear message. |
| One shard fails | Stage fails; the failing shard is named; post cleanup runs; no false green. |
| 512 MB OOM | Shard exits 137; reduce to 2 shards or record the gap; do not silently raise the limit. |
| Compose `run` does not apply the limits | `docker inspect` shows no NanoCpus/Memory cap; stop and add a dedicated shard service or explicit limits before running 4 shards. |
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

- `docker-compose.test.yml` — user decision: keep 1 CPU / 512 MB.
- `backend/jest.integration.config.js` — sharding is at container level.
- `backend/src/__tests__/integration/setup.js` — already per `DATABASE_URL`.
- `backend/integration-test/suites/*.test.sh` — curl suite stays serial.
- Product backend/frontend/agent code; `Jenkinsfile.cleanup`; node/label
  configuration.
- `planning/bp-137…/00`–`02`, `04`, `05` — planning docs are authoritative;
  update only `03` Results and the review record after the pilot.
