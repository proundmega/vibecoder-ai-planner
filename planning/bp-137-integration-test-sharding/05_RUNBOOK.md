# 05 — Runbook (bp-137-integration-test-sharding)

Operational procedures for the sharded Integration Tests stage. No
requirements, design or status here.

## Health signals

| Signal | Normal | Alert threshold |
|---|---|---|
| `Integration Tests` stage duration | ~100–130 s at 10 builds on the Z440 | > ~172 s (single-shard baseline) or a rising trend |
| Shard Jest summaries | Four summaries, 37 passed + 1 skipped suites / 311 passed + 1 skipped tests total | Missing shard, failed tests, or a different total |
| Shard DB creation | One `vibecode_shard_<i>` per build, no `createdb` error | Any `psql`/`createdb` failure before tests |
| Shard memory | `docker stats` well under 512 MB | OOM/exit 137 or repeated GC pressure |
| One-off containers | None after the stage | `docker ps` shows `...-test-run-...` leftovers |
| Host CPU/RAM | Z440 16C/32T, 64 GB; 4 shards × 10 builds = 40 test CPUs | Sustained host saturation, swap, or build timeouts |
| Postgres | Healthy; shard DBs connect | Migration/connection errors, disk pressure |

## Inspect

```bash
# Node/build logs
# Jenkins: <job>/<build>/consoleText; look for "Integration shard <i>/<n>"
# and "Integration-test daemon".

# Compose state for the build project
docker compose -f docker-compose.yml -f docker-compose.test.yml ps
docker compose -f docker-compose.yml -f docker-compose.test.yml logs --tail=100 postgres

# Shard databases
docker compose -f docker-compose.yml -f docker-compose.test.yml \
  exec -T postgres psql -U postgres -c '\l' | grep vibecode_shard

# Resource use
docker stats --no-stream

# One-off containers and labels
docker ps -a --filter label=com.vibecode.ci.job --filter label=com.vibecode.ci.build
```

## Recover

1. Confirm the failing shard/index in the Jenkins log; note the DB name and the
   Jest summary.
2. Re-run the same build with `INTEGRATION_SHARDS=2` to check whether the failure
   is shard-specific or global; use `1` for the legacy single-shard control.
3. If a shard DB is missing, let the stage recreate it idempotently; do not
   manually drop a DB that another live branch is using.
4. If a one-off container is orphaned, remove only that build-scoped container
   (`docker rm` by the build label/name); the normal path is `--rm` plus the
   post-stage `docker compose down -v`.
5. Re-run `--jest-shard <i>/<n>` locally with the same `DATABASE_URL` to
   reproduce; the DB must be migrated by `setup.js` first.

## Dead-letter / escalate

1. Stop retrying when the same shard fails twice at 512 MB with exit 137, or
   when the Postgres container reports disk/connection exhaustion.
2. Capture the failing shard log, `docker stats`, `df -h` and the Postgres
   logs; do not raise the memory limit or the shard count without a decision
   (see `00` D1/D4).
3. A human verifies the test failure is real and not a shard/DB provisioning
   fault before re-queueing.

## Manual sweep

```bash
# Dry-run the bp-135 cleanup for this build's labels/age; never broad-prune.
CI_DOCKER_HOST=unix:///var/run/docker.sock \
CI_DOCKER_DAEMON_ID="$(docker info --format '{{.ID}}')" \
bash agent/scripts/jenkins-docker-cleanup.sh --orphans --dry-run
```

## Rollback

1. Set `INTEGRATION_SHARDS=1` and rebuild; this uses the new one-shard/one-DB
   path (one-off test container plus `--curl-only`), not the legacy
   `run.sh --only` path.
2. If the stage itself is broken, revert the `Jenkinsfile`/`run.sh`/test change
   and rebuild; the old `run.sh --only` path remains available.
3. No database migration or data restore is required; shard DBs are ephemeral
   and disappear with the Compose Postgres volume. Do not delete the shared
   `postgres_data`/`uploads_data`/`vibecode_repos` volumes.

## Crash scenarios

| Crash point | Expected state | Recovery |
|---|---|---|
| Before shard DB creation | Stack up; no shard DBs; stage fails early | Re-run; DB creation is idempotent |
| During a shard's migrations | That shard DB partially migrated; other shards continue | Re-run the build with a fresh Compose project; do not reuse the partial DB |
| During Jest in one shard | One branch fails; the others report; stage fails | Inspect the named shard; re-run with 4 or 2 |
| During `--curl-only` | Shards passed; main DB fixtures may be partial; stage fails | Re-run the curl-only phase/build; `clean_db` resets the main DB |
| Abort/OOM at 10 builds | Some one-off containers may remain; host pressure | Use bp-135 label/age cleanup; reduce to 2 shards; inspect `docker stats` |
| Jenkins agent disconnect | Containers may remain on the agent | Reconnect; run the build-scoped `down -v`; bp-135 sweep |

## Review evidence

| Check | Command / signal | Expected |
|---|---|---|
| 4-shard stage | Jenkins build with `INTEGRATION_SHARDS=4` | Four branches; 37 passed + 1 skipped suites / 311 passed + 1 skipped tests |
| 2-shard fallback | Jenkins build with `INTEGRATION_SHARDS=2` | Two branches; same total; no 10-way regression |
| 1-shard rollback | Jenkins build with `INTEGRATION_SHARDS=1` | One branch; same total |
| Resource limit | `docker compose config`; `docker inspect` a one-off | `deploy.resources.limits.cpus: 1`, `memory: "536870912"`; `NanoCpus=1000000000`, `Memory=536870912` |
| Cleanup | `docker ps -a` after the stage | No build-scoped one-off test containers |
| Benchmark | 1/5/10 runs on `jenkins-builder-1` | Results recorded in `03` |

## Do not

- Do not run `docker system prune`, a name-prefix-only cleanup, or remove the
  shared `vibecoder-ai-planner`/`postgres_data`/`uploads_data`/`vibecode_repos`
  resources.
- Do not raise the 512 MB limit, the shard count or `maxWorkers` without the
  decision recorded in `00`.
- Do not point a shard at the main `vibecode` DB or reuse a shard DB across
  builds.
- Do not parallelize the curl suite in this ticket.
