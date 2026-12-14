# 01 — Requirement (bp-137-integration-test-sharding)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), file operations
> (`04`), deferred table (`00`).

## Problem

The `Integration Tests` stage runs the Jest integration suite in one
`test` container capped at 1 CPU / 512 MB. `jest.integration.config.js` sets
`maxWorkers: 1`, so 38 suites (37 passed + 1 skipped) / 312 tests
(311 passed + 1 skipped) execute one file at a time even when
the host has idle cores. On `jenkins-builder-1` at 10 concurrent builds the
stage takes about 172 s (about 113 s of Jest), the largest single stage in a
~545 s build. At 1–5 builds the host is even less utilised during this stage.

The suite is serial for legitimate reasons: one shared Postgres database, a
migration bootstrap in `setup.js`, and tests that perform global deletes or use
fixed identities. Raising `maxWorkers` on that shared database would race
migrations and fixtures. The change must add isolation, not just workers.

## Goals

1. Run the Jest integration suite as four independent shards by default, each
   in its own one-off `test` container and its own ephemeral Postgres database.
2. Keep the existing 1 CPU / 512 MB limit per test container.
3. Keep the curl suite serial and run it once, after the shards.
4. Make the shard count configurable (`1`, `2` or `4`) so the 10-way stress case
   can fall back to two shards without a code change.
5. Prove the change with the existing 1/5/10 build benchmark on the Z440 before
   making it the default.

## Non-goals

- No product/backend/frontend/agent code changes.
- Do not raise the 512 MB memory limit (user decision; see `00` D1).
- Do not enable `maxWorkers > 1` in `jest.integration.config.js`.
- Do not parallelize the curl suite (see `00` D5).
- Do not introduce a template database, runtime-balanced sharding or dynamic
  shard counts in this ticket (see `00` D2–D4).
- Do not pin the pipeline to a node label or change the Jenkins controller
  hardware here; those are separate CI decisions.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | The integration tests are isolated per database: each shard can run the full migration chain and its test files against its own DB without cross-shard interference. | Shards flake or fail on shared rows; the change is not viable. | The suite already uses one DB and passes; tests use unique IDs or per-test cleanup, and schema-creating tests use unique schema names. The 4-shard pilot must show the same 311 passed + 1 skipped of 312 tests (37 passed + 1 skipped suites of 38 total). | open |
| A2 | Jest 29.7 supports `--shard=i/n` with `maxWorkers: 1`; each shard receives a deterministic subset of test files. | The shard flag is unavailable or distributes work unevenly. | `backend/package.json` pins `jest ^29.7.0`; validate with `npx jest --listTests` and the pilot. | open |
| A3 | 512 MB is sufficient per shard because each shard runs one quarter of the suite; the current single-container run passes at 512 MB. | OOM/exit 137 in a shard; the pilot fails. | The current suite passes at 512 MB; measure `docker stats` during the 4-shard pilot. Fallback: `00` D1. | open |
| A4 | Four 1-CPU test containers per build are acceptable at 10 concurrent builds on the Z440's 16C/32T, or the `INTEGRATION_SHARDS=2` fallback is used. | The 10-way batch regresses; the default is wrong. | The 1/5/10 pilot compares 4 shards with the single-shard baseline; 2-shard control at 10-way. | open |
| A5 | The main `vibecode` database and the shard databases are independent; the curl suite's `clean_db` on the main DB does not touch shard data. | The curl suite wipes shard data or shards contaminate the curl fixtures. | `clean_db` targets the main DB; each shard gets its own `DATABASE_URL`; shard DBs are removed with the Compose Postgres volume. | open |
| A6 | `docker compose run --rm -T` one-off containers inherit the `test` service's 1 CPU / 512 MB limits, network and CI labels, and are removed after the run. | Shards exceed the resource envelope or leak containers. | Compose service config; verify with `docker inspect` on a shard container (NanoCpus/Memory); `docker compose run` is verified to apply the limits. If it does not, stop and record a blocked deviation; `docker-compose.test.yml` is not changed in this ticket. The post-stage `docker compose down -v` and bp-135 cleanup cover aborts; the pilot inspects `docker ps`. | open |
| A7 | The Jenkins node has enough CPU, RAM and disk for four shard DBs per build and up to 10 builds. | Host contention, Postgres I/O slowdown or disk pressure. | The Z440 has 64 GB and an SSD; monitor `docker stats`, `df -h` and stage durations during the pilot. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The Jenkins `Integration Tests` stage runs the Jest integration suite in four shards by default, each in a one-off `test` container with its own database `vibecode_shard_1..4`. | Four parallel shard branches are visible in the build log; each logs its shard index and DB name; the combined Jest result is 37 passed + 1 skipped suites (38 total) / 311 passed + 1 skipped tests (312 total), matching the single-shard run. |
| FR2 | The shard count is a Jenkins build parameter `INTEGRATION_SHARDS` with default `4`; empty/unset resolves to `4`; allowed values are `1`, `2`, `4`; any other non-empty value fails before tests. | A build with `INTEGRATION_SHARDS=2` creates two DBs and two branches; `1` runs one shard and passes; an empty/unset value uses 4; `3`, `0` or another non-empty value fails before tests with a clear message. |
| FR3 | `backend/integration-test/run.sh` supports `--jest-shard i/n` and `--curl-only`; `--only` and `--verbose` keep their current behaviour. | `--jest-shard 1/4` runs only `npx jest --config jest.integration.config.js --shard=1/4 --verbose` and does not run the curl suites; `--curl-only` runs the current post-Jest curl flow and does not run Jest; invalid shard/unknown arguments exit exactly 2; the legacy `--only` path is unchanged. |
| FR4 | Each shard receives a distinct `DATABASE_URL` for its own database; the main `vibecode` database is used only by the curl suite. | Shard logs show `vibecode_shard_<i>`; no shard connects to `vibecode`; the curl suite passes after the shards against the main DB. |
| FR5 | The `test` service keeps its 1 CPU / 512 MB resource limits, including on the one-off shard containers. | `docker-compose.test.yml` is unchanged; `docker compose config` reports `deploy.resources.limits.cpus: 1` and `deploy.resources.limits.memory: "536870912"`; `docker inspect` of a one-off shard container shows `NanoCpus=1000000000` and `Memory=536870912`; the pilot has no OOM/exit 137. |
| FR6 | Helper unit tests run once per build, the curl suite runs once, and the `Fleet Clean Cut` stage is unchanged. | The stage log contains one `helpers_unit.test.sh` invocation and one `run.sh --curl-only`; the `Fleet Clean Cut` log is unchanged. |
| FR7 | If one shard fails, the Integration stage fails (no false green), the other shards' results are still reported, and the post-stage cleanup runs. | A forced shard failure (temporary failing test in a branch) fails the stage; the log names the failing shard; `docker compose down -v` / bp-135 cleanup runs. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | The 4-shard Integration stage must not regress at 10 concurrent builds and should be faster at 1–5 builds on `jenkins-builder-1`. | The 1/5/10 pilot records per-build and stage times; 4-shard mean build at 10 is ≤ the single-shard baseline (~545 s), and the Integration stage is below the ~172 s baseline; target 100–120 s. |
| NFR2 | Shards are database-isolated; the full suite's coverage and skips are preserved and results are repeatable. | Two consecutive 4-shard pilots pass the same 311 tests + 1 skip (312 total); no cross-shard data or order-dependent failures. |
| NFR3 | The per-shard envelope stays at 1 CPU / 512 MB; the host stays within its CPU/RAM/disk budget at 10 builds. | `docker stats` shows no shard near 512 MB; no OOM/exit 137; `df -h` and host memory remain healthy during the 10-way pilot. |
| NFR4 | The change can be rolled back without a database migration or data loss. | `INTEGRATION_SHARDS=1` passes on the new one-shard/one-DB path; reverting the `Jenkinsfile`/`run.sh` change restores the legacy `--only` path; shard DBs disappear with the Compose project volume. |
| NFR5 | No new secrets or production data are exposed; the test-only DB credentials and docker.sock trust boundary are unchanged. | Security review finds no secret in the repo or new credential; the `DATABASE_URL` uses the existing test password; shard DBs are ephemeral test DBs. |
| NFR6 | The stage log is attributable per shard: shard count, index, DB name and pass/fail are visible. | The build log contains `Integration shard <i>/<n>`, the DB name, and a Jest summary per shard; a failure identifies the shard. |
| NFR7 | The local/legacy path remains compatible: `run.sh --only`, `--verbose`, `jest.integration.config.js`, `setup.js` and the curl suites are unchanged. | `bash -n backend/integration-test/run.sh` passes; the shell tests pass; a local `--only` run (or the CI legacy path with `INTEGRATION_SHARDS=1`) succeeds. |

## In scope

- `Jenkinsfile` Integration Tests stage.
- `backend/integration-test/run.sh` argument handling and the new shard/curl modes.
- A shell regression test for the new modes.
- The `INTEGRATION_SHARDS` build parameter and its validation.
- Ephemeral shard database creation in the Jenkins stage.
- The 1/5/10 pilot and `03` Results.
- The planning index entry in `PENDING.txt`.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | None | No product code changes. |
| Database/migrations | Test-only: creates ephemeral `vibecode_shard_1..4` databases per build; no schema migration and no `apply.js` change. | `02` data model; `setup.js` applies the existing chain per DB. |
| Frontend | None | No frontend changes. |
| Agent/harness | None | No agent changes. |
| Permissions/auth | None | Test-only Postgres credentials; no product auth changes. |
| Background jobs/external calls | Jenkins Integration stage; Docker Compose; test Postgres. | `Jenkinsfile`, `docker-compose.test.yml`. |
| Downstream tickets | bp-135 cleanup labels and bp-136 docs-only fastpath are unaffected; bp-110 concurrent builds supplies the per-build Compose project. | `00` dependencies. |
| Rollback | Set `INTEGRATION_SHARDS=1` or revert the `Jenkinsfile`/`run.sh`/test change; no data migration. | `03` rollback row. |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- Memory above 512 MB — see `00` D1.
- Pre-migrated template database — see `00` D2.
- Runtime-balanced shard split — see `00` D3.
- Dynamic shard count — see `00` D4.
- Parallel curl suite — see `00` D5.
- Multiple workers in one container — see `00` D6.
- Committed benchmark job/script — see `00` D7.

## Dependencies

- Depends on: see `00` frontmatter (`depends_on`).
- Blocks: none.
