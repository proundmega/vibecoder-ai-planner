# 02 — Design (bp-137-integration-test-sharding)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), file
> operations (`04`), status/deferrals (`00`).

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Jenkins Integration stage | yes | `Jenkinsfile` lines 334–565 | One long-lived `test` container; one `run.sh --only` runs Jest and the curl suites serially. |
| Integration runner | yes | `backend/integration-test/run.sh` | `npx jest` at line 98; `clean_db`/`seed_user`/curl suites follow in the same process; no shard or curl-only mode. |
| Test service limits | yes | `docker-compose.test.yml` lines 23–50 | Source `cpus: '1.0'`, `memory: 512M`; `docker compose config` normalizes to `deploy.resources.limits.cpus: 1` and `memory: "536870912"`; `command: sleep infinity`; the Jenkins stage `exec`s into it. |
| Jest integration config | yes | `backend/jest.integration.config.js` | `maxWorkers: 1` because the suite shares one database and a per-test-file migration bootstrap. |
| Integration DB bootstrap | yes | `backend/src/__tests__/integration/setup.js` | One `DATABASE_URL`; `setupFilesAfterEnv` runs `setup.js` per test file, so `beforeAll` applies the full `SQL_FILES` chain once per test file; the clean-cut reset is destructive on a shared DB. |
| Helper tests | yes | `backend/integration-test/helpers_unit.test.sh` | Run once per `run.sh` invocation today; would be duplicated by four shards. |
| Curl suites | yes | `backend/integration-test/run.sh` + `suites/*.test.sh` | Stateful, API-backed, ~18–22 s; must stay serial and run once. |
| Product backend/frontend/agent | no | — | No product code or schema change. |

**Key insight:** extend the existing CI stage with container- and
database-level isolation; do not change Jest's `maxWorkers`, `setup.js`, the
integration tests or the product code.

## Design summary

The Integration Tests stage keeps its current stack startup (Postgres, Redis,
API, frontend, long-lived `test` container) and then:

1. Creates `vibecode_shard_1..N` in the project's Postgres container.
2. Runs the helper unit tests once in the long-lived `test` container.
3. Runs `N` one-off `test` containers in parallel. Each gets
   `DATABASE_URL=postgresql://postgres:<test-password>@postgres:5432/vibecode_shard_<i>`
   and runs `bash integration-test/run.sh --jest-shard <i>/<N>`, which invokes
   `npx jest --config jest.integration.config.js --shard=<i>/<N> --verbose`.
4. Runs `bash integration-test/run.sh --curl-only` once in the long-lived
   `test` container against the main `vibecode` database, preserving the
   current `clean_db` → seed admin → curl suites sequence.
5. Leaves the `Fleet Clean Cut` stage unchanged.

```text
Integration Tests stage
  stack: postgres ─ redis ─ api ─ frontend ─ test (sleep infinity)
  create: vibecode_shard_1 .. vibecode_shard_N
  helpers_unit.test.sh  (once)
  parallel:
    test --jest-shard 1/N  -> vibecode_shard_1
    test --jest-shard 2/N  -> vibecode_shard_2
    ...
  test --curl-only         -> vibecode (main)
```

`N` comes from the `INTEGRATION_SHARDS` build parameter, default `4`; an
empty/unset value resolves to `4`; allowed values are `1`, `2`, `4`. `1` is
the rollback path; `2` is the 10-way fallback. Each shard
runs `maxWorkers: 1` inside a 1 CPU / 512 MB container, so the per-shard
envelope is unchanged and the host sees at most `N` test CPUs per build.

The one-off containers use `docker compose run --rm -T` on the `test` service,
so they inherit the image, network, `depends_on`, labels and resource limits.
The long-lived `test` container stays for the helper and curl phases.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| A · `maxWorkers: 4` in the existing test container | Smallest diff | The container is capped at 1 CPU; all workers share one DB, migration bootstrap and global deletes; would race/fail | rejected |
| B · Four full Compose stacks (Postgres/API/frontend/Redis per shard) | Maximum isolation | 4× stack memory/ports/startup; heavy cleanup; no benefit for DB-only Jest isolation | rejected |
| C · Four one-off `test` containers + four DBs on the existing stack | Preserves the 1 CPU / 512 MB envelope; code/test isolation; shared stack cost paid once | Per-test-file migration bootstraps remain; more DB connections; 4× Jest CPU at 10-way | chosen |
| D · Two shards only | Safer at 10-way | Leaves latency on the table at 1–5 builds | fallback via `INTEGRATION_SHARDS=2` |
| E · Template DB + skip/fast path per test file | Avoids re-running the migration chain in each `setup.js` bootstrap | Adds a template/skip contract; not needed for the first pilot | deferred (`00` D2) |
| F · Parallel curl suites | More wall-clock reduction | Stateful shared API/DB; high flake risk for ~20 s | deferred (`00` D5) |

## Data model & migrations

No production schema or migration change. Each build creates ephemeral
databases inside its own Compose Postgres container:

```sql
CREATE DATABASE vibecode_shard_1;
CREATE DATABASE vibecode_shard_2;
CREATE DATABASE vibecode_shard_3;
CREATE DATABASE vibecode_shard_4;
```

- The databases are created idempotently by the Jenkins stage with
  `psql -tAc "SELECT 1 FROM pg_database WHERE datname='...'"` + `createdb`.
- Each shard's `setup.js` applies the existing `SQL_FILES` chain to its own DB;
  `setupFilesAfterEnv` runs it per test file, so sharding distributes the files
  and their bootstraps across shards; it does not reduce the total bootstrap
  count. The `schema_migrations` ledger is per database.
- No `apply.js` or `_rollback.sql` change. The shard databases disappear with
  the build's Compose Postgres volume (`docker compose down -v`), so there is
  no migration rollback path to maintain.
- The main `vibecode` database is migrated by the existing `migrate` service
  and is used only by the curl suite.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Shard database creation fails | Postgres not healthy; permission/name error | `psql`/`createdb` error before the parallel block | The stage waits for the Postgres health check; use idempotent create; fail before tests; rerun the build | Check `docker compose logs postgres`; rerun |
| One shard fails | A test failure or OOM in one shard | `parallel` branch failure; the failing shard's Jest summary | `parallel` reports each branch; the stage fails; the other shards finish; post cleanup runs | Read the named shard log; reproduce with `--jest-shard i/N` |
| OOM / exit 137 at 512 MB | A shard's Jest process exceeds 512 MB | Docker exit code 137; `docker stats` | The current single-shard suite passes at 512 MB; each shard runs fewer tests; if it still happens, use `INTEGRATION_SHARDS=2` or `00` D1 | Inspect the shard log; record the requirement gap |
| Service limits not applied to one-off containers | Compose `run` ignores `deploy.resources.limits` for the ad-hoc container | `docker inspect` shows no NanoCpus/Memory cap; `docker stats` exceeds 1 CPU/512 MB | `run` applies the limits; verify the first shard with `docker inspect`; if it fails, stop and record a blocked deviation; do not change `docker-compose.test.yml` in this ticket | Stop the pilot; record the deviation; rerun after a plan change |
| 10-way CPU oversubscription | 4 shards × 10 builds = 40 test CPUs on 32 threads | Pilot build/stage times; host load | Compare 4 vs 2 shards at 10-way; keep 4 default only if it does not regress | Run `INTEGRATION_SHARDS=2` if needed |
| Shard imbalance | `--shard` splits by file count, not runtime | Shard durations differ widely; the slowest shard gates the stage | Measure per-file/shard times; adjust with `--testPathPattern` groups or `00` D3 | Record the split in `03` Results |
| Orphan one-off container after abort | Build aborted during a shard | `docker ps` shows a `run` container; disks/ports accumulate | `--rm` removes normal exits; `docker compose down -v`/bp-135 cleanup handles aborts; never broad-prune | Inspect the project labels; remove only the build-scoped resource |
| `DATABASE_URL` password/URL parsing | Password with reserved characters, wrong user | Shard connection error at startup | The test password is `changeme`; use the same Compose value; do not URL-encode manually unless the password changes | Fix the URL; rerun |
| Main DB / shard contamination | A shard points at `vibecode` or the curl suite cleans a shard DB | Shard logs show the DB name; curl fixtures missing | Distinct DB per shard; `clean_db` targets the main DB; assert the DB name in the log | Stop the build; inspect the URLs |
| Repeated per-test-file migration cost | `setupFilesAfterEnv` runs `setup.js` per test file; sharding distributes, not reduces, the bootstraps | Shard startup time is a large share of the stage | Measure first; `00` D2 template DB/skip path if needed | Record in `03` |
| `INTEGRATION_SHARDS` drift | Jenkins branches, DB creation and `i/N` disagree | A shard's `--shard` n or DB count mismatches | One validated parameter feeds all three; reject values outside 1/2/4 | Fix the parameter; rerun |

## Security considerations

- Authentication/authorization: no product auth change. Postgres uses the
  existing test-only `postgres` user and test password from the Jenkins
  environment.
- Input validation: an empty/unset `INTEGRATION_SHARDS` resolves to `4`;
  the resolved value is validated to `1`, `2` or `4`;
  `run.sh` validates `<i>/<n>` (positive integers, `i <= n`). The shard DB name
  is derived from the validated index, not user input.
- Secrets: no new secret. `POSTGRES_PASSWORD`/`DATABASE_URL` are the existing
  CI test credentials; do not use a production password. The URL is passed with
  `docker compose run -e`; avoid `set -x` around the expansion so the password
  is not echoed. If the test credential ever becomes sensitive, move it to a
  Jenkins credential and mask it.
- Audit: the Jenkins build log records the shard count, index and DB name; no
  product audit event is added.
- Data exposure: shard databases are ephemeral and build-scoped; no production
  data. The one-off containers inherit the existing docker.sock mount and trust
  boundary; do not add host paths or privileged mode.
- Rate limiting/abuse: not applicable; the test stack is isolated to the build.

## Performance

- Expected load: `N` test containers × 1 CPU per build; at 10 builds with
  `N=4`, 40 test CPUs plus 10 Postgres/API/frontend/Redis stacks. The Z440 has
  16C/32T and 64 GB; the pilot measures whether 40 containers fit.
- Jest work per shard: about one quarter of 113 s at 10-way (single shard) plus
  the per-test-file `setup.js` bootstrap cost; the stack startup (~40 s) and
  curl suite (~18 s) are fixed. Sharding distributes the bootstraps, it does
  not reduce their total.
- Query/index risks: none new; the four shard DBs each run the migration chain,
  increasing Postgres CPU/IO per build. Measure the migration share before
  considering `00` D2.
- Pagination: not applicable.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| 40 test CPUs at 10-way on 32 threads | Longer shards; the stage may not improve | 2-shard fallback via `INTEGRATION_SHARDS`; pilot 4 vs 2 |
| 512 MB per shard is too tight | OOM/exit 137 | Current single-shard passes at 512 MB; each shard runs fewer tests; `00` D1 only if measured |
| Compose `run` does not apply the 1 CPU/512 MB limits | Shards exceed the envelope; 4×10 could exhaust the host | Verify `docker inspect`; if it fails, stop and record a blocked deviation; `docker-compose.test.yml` is not changed in this ticket |
| Jest `--shard` imbalance | One slow shard gates the stage | Measure shard durations; `00` D3 for a runtime-balanced split |
| Per-test-file migration bootstraps | Added startup time and DB load; sharding distributes, not reduces, the total | Measure; `00` D2 template DB/skip path |
| Curl suite runs after the shards | A shard failure delays the curl result | The stage already fails; the curl suite runs only on a green shard block, or is skipped on failure; preserve the current fail-fast semantics |
| One-off container leak on abort | Disk/port/memory accumulation | `--rm`; `docker compose down -v`; bp-135 labels/cleanup; no broad prune |
| `--only`/`--verbose` regression | Local workflow breaks | Shell tests; keep the legacy path untouched |
| Main DB reuse across retries | Stale fixtures | `clean_db` before the curl suite; shard DBs recreated/cleaned per build |

## Review focus

Point the independent reviewer at the risky seams; do not ask it to rediscover
the whole design.

| Area | Why it is risky | Reviewer check |
|---|---|---|
| `run.sh` argument parsing and refactor | A shell regression breaks the local/legacy path | `bash -n`; shell parse cases for `--jest-shard`, `--curl-only`, `--only`/`--verbose` and invalid args; a local legacy smoke run |
| Jenkins `parallel` closures | Groovy loop-variable capture can make every branch run the last shard | Verify `def idx = i` (or equivalent) and inspect a 4-shard build log |
| DB isolation | A shard pointed at the main DB invalidates the whole design | Each shard's `DATABASE_URL` points at `vibecode_shard_i`; logs show the DB name, never the full URL |
| Resource envelope | The user requires 512 MB/1 CPU per shard | `docker-compose.test.yml` unchanged; `docker compose config` (normalized `deploy.resources.limits`); `docker inspect`; no `maxWorkers` change |
| Cleanup/failure semantics | A failed shard must not leave a false green or orphan containers | Forced-failure build; `docker ps`/labels; post cleanup |
| Benchmark claims | The performance NFR is the reason for the ticket | `03` Results cite build numbers, stage times and the baseline |

## Rollout

1. Implement `run.sh` + shell test; keep the Jenkins stage on the legacy path
   until the new modes pass locally.
2. Add `INTEGRATION_SHARDS` (default 4; empty/unset → 4) and the 4-shard
   Jenkins stage; run a branch build with `INTEGRATION_SHARDS=4`, `2` and `1`,
   plus an empty parameter/default build.
3. Run the 1/5/10 benchmark on `jenkins-builder-1` with 4 shards; record the
   Integration stage and total build times against the single-shard baseline.
   If 10-way regresses, keep `INTEGRATION_SHARDS=2` for that case and record
   the decision in `03`.
4. Rollback: set `INTEGRATION_SHARDS=1` (one shard, one DB) or revert the
   `Jenkinsfile`/`run.sh`/test change. No database migration or data cleanup is
   required; the shard DBs are ephemeral.
