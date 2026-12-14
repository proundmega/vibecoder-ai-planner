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
2. **Jenkins stage** — add the `INTEGRATION_SHARDS` parameter (default 4;
   empty/unset → 4; allowed 1/2/4), create the shard DBs, run the helper tests
   once, run the shards in `parallel`, and run `--curl-only` once. Verify: a
   branch build with `INTEGRATION_SHARDS=4`, `2` and `1`, plus an empty
   parameter/default build.
3. **Pilot** — run the 1/5/10 benchmark on `jenkins-builder-1` with 4 shards;
   run a 2-shard control at 10-way if 4 shows contention. Record per-build,
   stage and success data in Results.
4. **Closeout** — update `PENDING.txt`, record the review and results, run the
   planning checks, and decide whether 4 stays the default or 2 is used at
   10-way.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/integration-test/run.sh` | MODIFY | Parse `--jest-shard i/n`, `--curl-only`, `--only` and `--verbose`; add the `RUN_SH_TEST=1` parse-print hook; factor Jest and curl phases; validate shard args with exit 2. |
| `backend/integration-test/run_sharding.test.sh` | CREATE | Shell test for `--jest-shard`, invalid exit 2, and the `RUN_SH_TEST` parse of `--only`/`--verbose`/`--curl-only`; full legacy path is a local smoke. |
| `Jenkinsfile` | MODIFY | Add `INTEGRATION_SHARDS` (empty/unset → 4); create shard DBs; echo shard/index/DB; helper tests once; parallel shard branches; curl-only once. Keep the 60-minute timeout and post cleanup. |
| `PENDING.txt` | MODIFY | Update the existing `bp-137` row added by the planning PR; do not add a second row. |
| `planning/bp-137-integration-test-sharding/` | CREATE | This full suite (`00`–`05`). |
| `docker-compose.test.yml` | NO CHANGE | Keep the source `cpus: '1.0'` / `memory: 512M` under `deploy.resources.limits`; `docker compose config` normalizes to `cpus: 1` / `memory: "536870912"`. |
| `backend/jest.integration.config.js` | NO CHANGE | Keep `maxWorkers: 1`; sharding is at the container level. |
| `backend/src/__tests__/integration/setup.js` | NO CHANGE | It already applies migrations per `DATABASE_URL`. |
| `backend/integration-test/suites/*.test.sh` | NO CHANGE | The curl suite stays serial. |
| Product backend/frontend/agent code | NO CHANGE | CI-only ticket. |

## Dependencies

- Ticket dependencies: see `00` frontmatter (`depends_on`).
- `jenkins-builder-1` for the 1/5/10 pilot; the change itself is node-agnostic.
- Docker Compose v2 with `run --rm -T` and service resource limits.

## Migration notes

No production migration, no `apply.js` change, no rollback SQL. The Jenkins
stage creates ephemeral `vibecode_shard_1..4` databases per build; each shard's
`setup.js` applies the existing chain per test file (`setupFilesAfterEnv`), and
the databases disappear with the build's Compose Postgres volume
(`docker compose down -v`). The main `vibecode` database is unchanged and
remains the curl suite's target.

## Verification matrix (canonical)

One row per requirement. This table is the contract between `01` and the code.

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | CI | `Jenkinsfile` | `Integration Tests` runs four parallel shard branches, each logs `Integration shard <i>/<n> (vibecode_shard_<i>)`, and the combined result is 37 passed + 1 skipped suites / 311 passed + 1 skipped tests | Jenkins branch build with `INTEGRATION_SHARDS=4`; record the DB names in Results |
| FR2 | CI | `Jenkinsfile` | Empty/unset → 4; 1/2/4 accepted; 3/0/other rejected before tests | Jenkins builds with an empty parameter, `2` and `1`; `3` fails before tests |
| FR3 | bash unit + CI | `create:backend/integration-test/run_sharding.test.sh`, `Jenkinsfile` | `--jest-shard` runs only Jest with `--shard`; `RUN_SH_TEST` parses `--only`, `--verbose`, `--only --verbose` and `--curl-only`; invalid shard/unknown args exit exactly 2; the CI stage runs the curl suite once | `bash backend/integration-test/run_sharding.test.sh`; 4-shard branch build log |
| FR4 | CI | `Jenkinsfile`, `create:backend/integration-test/run_sharding.test.sh` | Each shard logs `vibecode_shard_<i>`; no shard uses `vibecode` | 4-shard branch build; inspect shard logs |
| FR5 | CI | `docker-compose.test.yml` | Test service and one-off shard container keep 1 CPU / 512 MB; normalized config is `deploy.resources.limits` | `docker compose -f docker-compose.yml -f docker-compose.test.yml config`; `docker inspect` a one-off shard container during the pilot (`NanoCpus=1000000000`, `Memory=536870912`) |
| FR6 | CI | `Jenkinsfile` | Helper tests once; curl suite once; Fleet Clean Cut unchanged | 4-shard branch build log |
| FR7 | CI | `Jenkinsfile` | One failing shard fails the stage, names the shard and cleans up | Temporary failing test in a branch; inspect the log and `docker ps` |
| NFR1 | benchmark | `planning/bp-137-integration-test-sharding/03_ARCHITECT_IMPLEMENTATION.md` | 1/5/10 build times and Integration stage vs baseline | 1/5/10 benchmark on `jenkins-builder-1`; record Results |
| NFR2 | CI | `Jenkinsfile` | Two 4-shard runs pass 37 passed + 1 skipped suites / 311 passed + 1 skipped tests with no order-dependent failures | Two consecutive 4-shard builds |
| NFR3 | benchmark | `planning/bp-137-integration-test-sharding/03_ARCHITECT_IMPLEMENTATION.md` | No shard near 512 MB; no OOM/exit 137; host healthy at 10 builds | `docker stats`/build logs during the 10-way pilot |
| NFR4 | CI | `Jenkinsfile` | `INTEGRATION_SHARDS=1` passes on the new one-shard path; reverting restores the legacy `--only` path without a migration | Jenkins build with `1`; `git revert` check in a scratch branch |
| NFR5 | security review | `planning/bp-137-integration-test-sharding/02_ARCHITECT_DESIGN.md` | No new secret, production data or privilege | Review the `Jenkinsfile`/compose diff; `git grep` for credentials |
| NFR6 | CI | `Jenkinsfile` | Log shows shard count, index and DB name; failures are attributable | 4-shard branch build log |
| NFR7 | bash unit + local smoke | `create:backend/integration-test/run_sharding.test.sh` | `RUN_SH_TEST` parses `--only`/`--verbose`; `bash -n` passes; a local `--only` legacy smoke still succeeds | `bash -n backend/integration-test/run.sh`; shell test; local `bash backend/integration-test/run.sh --only` with the stack up |

A requirement with no row is not done. Name each test with its ID where the
test framework allows it; the shell test's case comments carry the IDs and it
prints a final PASS.

## Review record

Record the review loop, not a narrative. The reviewer is a separate session/
agent (see `planning/README.md` §Review policy); the second pass is `fg-47`.

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary (separate session) | 5 blocking: empty-shard contradiction; shell-test coverage/exit code; compose-config expectation; cleanup-script path; dependency graph. 9 non-blocking. | Updated `00`–`05` in PR #544; see the review changes. | pending |
| 1 | primary (separate session) | 1 blocking: dropped second `wait_for_api`; 6 non-blocking: test-first hermeticity, updated date, review-focus URL, shell-test case-ID claim, missing unknown/`--only`/`--verbose` cases, rollback wording. | Updated `00`–`05`; see this review. | pending |
| impl-1 | independent read-only session (PR #548) | 1 blocking: full/`--only` exited after Jest, silently skipping `seed_user` and all curl suites; 6 non-blocking: full-path test gap, FR7/NFR7 evidence gaps, synthetic probe/exact match, NFR3 RSS not sampled, status hash, DB URL in argv. | Fixed in `8a4dd810`: fall through to `run_curl_suite`; full-path regression assertion fails on the old dispatch and passes on the fix; probe uses `grep -qx`. | APPROVE (no blocking findings) |

Only blocking findings gate. Non-blocking findings belong in the deferred
register or a follow-up ticket, not an endless round.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-13 | `4cff410e` | shell/local | Test-first: `run_sharding.test.sh` failed against the legacy `run.sh` (hermetic fake `npx`/`docker`/`curl`), then passed after the refactor; `bash -n` clean; Jenkins pipeline model validated. |
| 2026-12-13 | `4cff410e` | Jenkins #1/#2 | FAILURE before integration: the Backend-stage shell test needs `jq`, which the Jenkins agent does not have. Fixed in `a0c92c78` by running it in the test container and suppressing xtrace around the shard DB URL. |
| 2026-12-13 | `a0c92c78` | Jenkins #3 | FAILURE before integration: the branch/workspace path contained `integration`, so Jest's unanchored `testPathIgnorePatterns` ignored every backend test ("No tests found"). Renamed the branch to `feat/bp-137-ci-shards`; recorded D8. |
| 2026-12-13 | `b5a91a31` | Jenkins #1 (4 shards) | Integration stage reached: 4 shard DBs, 4 one-off branches, shell test PASS, and shard totals exactly 37 passed + 1 skipped suites / 311 passed + 1 skipped tests. Curl phase failed because the refactor made the seeded token a lowercase local; the sourced suites read global `ADMIN_TOKEN`. Fixed in `d2226c26`. |
| 2026-12-13 | `d2226c26` | Jenkins #2 (4 shards) | SUCCESS in 447 s. Four `vibecode_shard_1..4` branches; 37 passed + 1 skipped suites / 311 passed + 1 skipped tests; curl suite ran once (169 passed, 0 failed); `INTEGRATION_SHARDS=4`; no OOM/exit 137. |
| 2026-12-13 | `6a71b2c1` | Jenkins #3 (2 shards) | SUCCESS in 464 s. Two `vibecode_shard_1..2` branches; shard suites 18 passed + 1 skipped of 19 and 19 passed of 19 (37 passed + 1 skipped total); 311 passed + 1 skipped tests; curl once (169 passed). |
| 2026-12-13 | `6a71b2c1` | Jenkins #4 (1 shard) | SUCCESS in 510 s. One `vibecode_shard_1` branch; 37 passed + 1 skipped suites / 311 passed + 1 skipped tests; curl once (169 passed). |
| 2026-12-13 | `6a71b2c1` | Jenkins #6 (3 shards) | FAILURE before DB creation with `INTEGRATION_SHARDS must be 1, 2 or 4 (empty defaults to 4), got '3'`; no shard DB was created. |
| 2026-12-13 | `6a71b2c1` | local config | `docker compose -f docker-compose.yml -f docker-compose.test.yml config --format json` → test service `deploy.resources.limits` = `{cpus: 1, memory: "536870912"}`. |
| 2026-12-14 | `6a71b2c1` | Jenkins #7–#10 (5-way) | Four explicit 4-shard builds: 461.9 s, 460.1 s, 465.4 s, 454.8 s (avg 460.6 s); all green with the same 37 + 1 / 311 + 1 totals and 169 curl tests. |
| 2026-12-14 | `6a71b2c1` | Jenkins #11 (empty) | `INTEGRATION_SHARDS` empty resolved to 4: four `createdb` calls, four `vibecode_shard_1..4` branches, 37 + 1 / 311 + 1 totals, 169 curl tests, 467.6 s. |
| 2026-12-14 | `6a71b2c1` | Jenkins #12–#21 (10-way) | 10/10 SUCCESS. avg 538.8 s, wall 631.4 s, Integration stage avg 156.1 s; every build 37 passed + 1 skipped suites / 311 passed + 1 skipped tests and 169 curl tests. Baseline 544.9 s / 634.6 s → 4 shards stays the default; no 2-shard control needed. No OOM/exit 137 observed. Peak shard RSS was not sampled because the agent's Docker socket is not reachable from the workspace; the 512 MB cap is enforced by the new `docker compose run` probe. |
| 2026-12-14 | `6a489fa6` | PR #548 build #1 | SUCCESS in 468.9 s. `Shard container limits: NanoCpus=1000000000 Memory=536870912`; four `vibecode_shard_1..4` branches; 37 passed + 1 skipped / 311 passed + 1 skipped; curl once (169 passed); Integration stage 160 s; GitHub status pass. |
| 2026-12-14 | `8a4dd810` | PR #548 builds #2–#4 | Three green 4-shard builds on the blocking fix (460.2 s, 463.5 s, 449.2 s); each prints the limits probe and the exact 37 + 1 / 311 + 1 totals with 169 curl tests. |
| 2026-12-14 | `8a4dd810` | PR #548 builds #5–#14 (2-shard control) | 10/10 SUCCESS. All-build avg 625.0 s, wall 991.6 s; first 7 builds avg 507.3 s, last 3 avg 899.5 s. The wave was staggered by background Cypress jobs, so this is not a clean 4-vs-2 comparison; 4 stays the default and D11 reruns the control on an idle host. |
| 2026-12-14 | `8a4dd810` + `62d3e7dd` | Jenkins `test/bp-137-forced-failure` #1 | FAILURE as intended: shard 4 failed `zzForcedFailure` (1 failed, 8 passed), `Failed in branch shard-4`, stage exit 1, and the post cleanup completed for the Compose project; no false green. |
| 2026-12-14 | `8a4dd810` | shell/local | Review finding: full/`--only` skipped the curl phase. Fixed; the new assertion fails on the old dispatch (`FAIL: --only did not reach the curl phase`) and passes on the fix. |
| 2026-12-14 | `d178a551` | PR #548 | Merged; final docs head `c65b675b` build #15 green (453.1 s) with the limits probe and exact totals; independent review APPROVE. |

## Performance (NFR1/NFR3)

Single-build stage timings from the build logs; the 10-way baseline is the
prior `jenkins-builder-1` measurement (avg/wall over ten concurrent builds).

| Run | Builds | Shards | Total avg | Wall | Integration stage avg | Notes |
|---|---|---|---|---|---|---|
| Z440 10-way baseline | 10 | 1 | 544.9 s | 634.6 s | n/a | prior single-shard stage; comparison target |
| #2 | 1 | 4 | 447 s | 447 s | 156 s | first green 4-shard smoke |
| #3 | 1 | 2 | 464 s | 464 s | 173 s | 2-shard fallback |
| #4 | 1 | 1 | 510 s | 510 s | 217 s | 1-shard rollback path |
| #5 | 1 | 4 | 446 s | 446 s | 147 s | auto 4-shard repeat |
| 5-way | 5 | 4 | 462.0 s | 507.6 s | 144 s | four explicit + one empty; all four shards |
| 10-way | 10 | 4 | 538.8 s | 631.4 s | 156.1 s | 10/10 green; beats the 544.9 s / 634.6 s baseline |
| 10-way 2-shard | 10 | 2 | 625.0 s | 991.6 s | n/a (staggered) | all green; first 7 avg 507.3 s, last 3 avg 899.5 s under background load; D11 rerun |

## Accepted verification deviations

- **NFR3 / peak RSS:** the agent's Docker socket is not reachable from the workspace, so per-shard RSS was not sampled. The 512 MB cap is enforced and asserted by the probe; 10/10 10-way builds had no OOM or exit 137. Follow-up D10.
- **NFR7 / local `--only`:** the hermetic regression proves the full path reaches the post-Jest seed/login step, and the CI `--curl-only` run covers the 169 curl assertions. A real local `--only` smoke was not run to avoid disturbing the local pilot stack. Follow-up D9.
- **FR5 / probe shape:** the probe is a synthetic one-off from the same `test` service, not the first actual shard; it proves `docker compose run` applies `NanoCpus=1000000000` / `Memory=536870912`.
- **NFR5 / argv:** the shard `DATABASE_URL` is passed with `docker compose run -e`; `set +x` keeps it out of Jenkins logs and the credential is the existing test password.
