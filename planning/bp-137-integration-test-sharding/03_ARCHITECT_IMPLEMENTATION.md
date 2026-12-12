# 03 — Implementation (bp-137-integration-test-sharding)

> **Owns:** work order, per-file changes, verification matrix, review record,
> results.
> **Not here:** design rationale (`02`), exact signatures (`04`), status
> (`00`). Delete optional sections that do not apply.

## Plan

Ordered slices; each should be independently verifiable.

1. **Runner modes** — add `--jest-shard i/n` and `--curl-only` to
   `backend/integration-test/run.sh`, preserve `--only`/`--verbose`, and create
   the shell regression test first. Verify: `bash -n` and the shell test.
2. **Jenkins stage** — add the `INTEGRATION_SHARDS` parameter (default 4,
   allowed 1/2/4), create the shard DBs, run the helper tests once, run the
   shards in `parallel`, and run `--curl-only` once. Verify: a branch build
   with `INTEGRATION_SHARDS=4`, `2` and `1`.
3. **Pilot** — run the 1/5/10 benchmark on `jenkins-builder-1` with 4 shards;
   run a 2-shard control at 10-way if 4 shows contention. Record per-build,
   stage and success data in Results.
4. **Closeout** — update `PENDING.txt`, record the review and results, run the
   planning checks, and decide whether 4 stays the default or 2 is used at
   10-way.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/integration-test/run.sh` | MODIFY | Parse `--jest-shard i/n` and `--curl-only`; factor Jest and curl phases; keep `--only`/`--verbose`; validate shard args. |
| `backend/integration-test/run_sharding.test.sh` | CREATE | Shell regression test for the new modes, invalid shard values, and the legacy path. |
| `Jenkinsfile` | MODIFY | Add `INTEGRATION_SHARDS`; create shard DBs; helper tests once; parallel shard branches; curl-only once. Keep the 60-minute timeout and post cleanup. |
| `PENDING.txt` | MODIFY | Add the `bp-137` index row with the `Planned` label. |
| `planning/bp-137-integration-test-sharding/` | CREATE | This full suite (`00`–`05`). |
| `docker-compose.test.yml` | NO CHANGE | Keep `cpus: '1.0'` and `memory: 512M`; verify with `docker compose config`. |
| `backend/jest.integration.config.js` | NO CHANGE | Keep `maxWorkers: 1`; sharding is at the container level. |
| `backend/src/__tests__/integration/setup.js` | NO CHANGE | It already applies migrations per `DATABASE_URL`. |
| `backend/integration-test/suites/*.test.sh` | NO CHANGE | The curl suite stays serial. |
| Product backend/frontend/agent code | NO CHANGE | CI-only ticket. |

## Dependencies

- bp-135 Docker cleanup labels/teardown (merged) for abort cleanup.
- bp-136 docs-only fastpath (merged) keeps docs PRs out of the stage.
- bp-110 per-build Compose project names (merged).
- `jenkins-builder-1` for the 1/5/10 pilot; the change itself is node-agnostic.
- Docker Compose v2 with `run --rm -T` and service resource limits.

## Migration notes

No production migration, no `apply.js` change, no rollback SQL. The Jenkins
stage creates ephemeral `vibecode_shard_1..4` databases per build; each shard's
`setup.js` applies the existing chain, and the databases disappear with the
build's Compose Postgres volume (`docker compose down -v`). The main `vibecode`
database is unchanged and remains the curl suite's target.

## Verification matrix (canonical)

One row per requirement. This table is the contract between `01` and the code.

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | CI | `Jenkinsfile` | `Integration Tests` runs four parallel shard branches and each logs its DB | Jenkins branch build with `INTEGRATION_SHARDS=4`; record the URL in Results |
| FR2 | CI | `Jenkinsfile`, `create:backend/integration-test/run_sharding.test.sh` | `INTEGRATION_SHARDS` accepts 1/2/4 and rejects 3/0/empty | Jenkins builds with `2` and `1`; `bash backend/integration-test/run_sharding.test.sh` |
| FR3 | bash unit + CI | `create:backend/integration-test/run_sharding.test.sh`, `Jenkinsfile` | `--jest-shard` runs only Jest with `--shard`; `--curl-only` runs only curl; invalid args exit 2; `--only` unchanged; the CI stage runs the curl suite once after the shards | `bash backend/integration-test/run_sharding.test.sh`; 4-shard branch build log |
| FR4 | CI | `Jenkinsfile`, `create:backend/integration-test/run_sharding.test.sh` | Each shard gets `vibecode_shard_<i>`; no shard uses `vibecode` | 4-shard branch build; inspect shard logs |
| FR5 | CI | `docker-compose.test.yml` | Test service and one-off shard container keep 1 CPU / 512 MB | `docker compose -f docker-compose.yml -f docker-compose.test.yml config`; `docker inspect` a one-off shard container during the pilot |
| FR6 | CI | `Jenkinsfile` | Helper tests once; curl suite once; Fleet Clean Cut unchanged | 4-shard branch build log |
| FR7 | CI | `Jenkinsfile` | One failing shard fails the stage, names the shard and cleans up | Temporary failing test in a branch; inspect the log and `docker ps` |
| NFR1 | benchmark | `planning/bp-137-integration-test-sharding/03_ARCHITECT_IMPLEMENTATION.md` | 1/5/10 build times and Integration stage vs baseline | 1/5/10 benchmark on `jenkins-builder-1`; record Results |
| NFR2 | CI | `Jenkinsfile` | Two 4-shard runs pass 37 suites / 312 tests / 1 skip with no order-dependent failures | Two consecutive 4-shard builds |
| NFR3 | benchmark | `planning/bp-137-integration-test-sharding/03_ARCHITECT_IMPLEMENTATION.md` | No shard near 512 MB; no OOM/exit 137; host healthy at 10 builds | `docker stats`/build logs during the 10-way pilot |
| NFR4 | CI | `Jenkinsfile`, `create:backend/integration-test/run_sharding.test.sh` | `INTEGRATION_SHARDS=1` and revert restore the single-shard stage without a migration | Jenkins build with `1`; `git revert` check in a scratch branch |
| NFR5 | security review | `planning/bp-137-integration-test-sharding/02_ARCHITECT_DESIGN.md` | No new secret, production data or privilege | Review the `Jenkinsfile`/compose diff; `git grep` for credentials |
| NFR6 | CI | `Jenkinsfile` | Log shows shard count, index and DB name; failures are attributable | 4-shard branch build log |
| NFR7 | bash unit | `create:backend/integration-test/run_sharding.test.sh` | `--only`/`--verbose` and `bash -n` still pass | `bash -n backend/integration-test/run.sh`; shell test |

A requirement with no row is not done. Name each test with its ID where the
test framework allows it; the shell test prints the case IDs.

## Review record

Record the review loop, not a narrative. The reviewer is a separate session/
agent (see `planning/README.md` §Review policy); the second pass is `fg-47`.

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | pending (separate session) | — | — | — |

Only blocking findings gate. Non-blocking findings belong in the deferred
register or a follow-up ticket, not an endless round.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | Planned; implementation and 1/5/10 pilot pending |
