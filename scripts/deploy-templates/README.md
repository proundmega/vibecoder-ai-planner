# Vibecode deployment package

This package contains everything needed to run the Vibecode planner **without
checking out or building the source code**. The Vibecode application images
(running on the server and remote agent) are pulled from the Gitea container
registry and pinned by digest in the generated Compose files. Upstream
services in the server stack (PostgreSQL, Redis, pgAdmin and the Docker socket
proxy) remain on their upstream tags.

## Contents

```text
release.env                  image references pinned by digest (no secrets)
server/
  docker-compose.yml         production stack (api, manager, migrate, frontend, postgres, redis, docker-proxy)
  .env.example               server configuration template (NODE_ENV=production)
  env-migrate.sh             merge new template keys into an existing server/.env
  deploy.sh                  pull images and start the stack
agent/
  docker-compose.yml         remote supervisor host, host-mode-only (trusted repositories only)
  .env.example               agent configuration template
  agent.ini.example          declared runtime roles/models list
  env-migrate.sh             merge new template keys into an existing agent/.env
  deploy.sh                  pull the agent image and start the supervisor
```

Both `.env.example` files document every Compose-interpolated variable with
its explanation and safe default; edit only the settings you need. Configure
operator flags in `.env` only: generated `docker-compose.yml` files are release
artifacts and must not be edited directly. New flags belong in `.env.example`
and are interpolated into Compose as `${VAR:-default}`.

## Prerequisites

- Docker Engine with the Compose plugin on both the server and remote agent hosts.
- Bash 4+ and standard coreutils (used by `deploy.sh` and `env-migrate.sh`).
- The Gitea registry is reachable from both hosts. If it is served over plain
  HTTP (for example `192.168.3.51:3300`), add it to `insecure-registries` in the
  Docker daemon configuration on each host and restart Docker.
- If the Gitea packages are private, authenticate first:
  `docker login 192.168.3.51:3300` (username `gitadmin`, password or token).

## Server (main host)

```bash
cd server
cp .env.example .env
# Edit .env: set POSTGRES_PASSWORD, JWT_SECRET, ENCRYPTION_KEY, ALLOWED_ORIGINS,
# API_PORT, FRONTEND_PORT and any other settings you need. Keep NODE_ENV=production.
./deploy.sh
```

`deploy.sh` pulls the digest-pinned images, runs the one-shot `migrate` service
and starts the stack, then waits for the API and frontend health checks. The
frontend is exposed on `FRONTEND_PORT` (default `3002`) and the API on
`API_PORT` (default `3001`). Data lives in the Docker named volumes
`vibecode_postgres_data` and `vibecode_uploads_data`; the shared repository
volume is `vibecode_repos` (override with `REPO_VOLUME`). The generated
`server/.env.example` explicitly sets `NODE_ENV=production` and the Compose
file defaults to production, so API errors do not leak stack traces and
production-only validation and webhook defaults stay active. `POOL_AGENT_IMAGE`
(and the other release image references) are pinned literally by digest in the
generated Compose file, not left for `.env` overrides.

## Remote agent host (host-mode-only, trusted repositories only)

This remote agent package is **host-mode-only and only for trusted
repositories**. Its generated Compose file fixes `SANDBOX_MODE=host`,
`SANDBOX_NETWORK=none` and `SANDBOX_REQUIRE=false` and does not include the
Docker sandbox overlay, the restricted Docker proxy network or sandbox/proxy
image pulls. Repository-controlled install and verification commands therefore
run on the supervisor host filesystem; that is **not a security boundary**. If
you need Docker-mode sandboxing for untrusted repositories, run the supervisor
on the server's Docker host with the source `agent/docker-compose.yml` plus
`agent/docker-compose.sandbox.yml` (and its `docker-proxy`) instead of this
remote package.

```bash
cd agent
cp .env.example .env
cp agent.ini.example agent.ini
# Edit .env: BACKEND_URL, ENROLLMENT_TOKEN (first boot only), and set
# ALLOW_INSECURE_AGENT_ENROLLMENT=1 when the backend is plain HTTP on the LAN.
# SANDBOX_MODE is fixed to host by docker-compose.yml; do not enable Docker
# sandbox or fix-worker settings in this package.
# Edit agent.ini: declare worker/reviewer/planner roles, model refs and counts.
mkdir -p repos && sudo chown 100:101 repos
./deploy.sh
```

The first boot enrolls the host with the one-time `ENROLLMENT_TOKEN`; the
credential volume (`agent_credentials`) is the durable node identity for later
restarts and updates. Keep that volume (do not run `docker compose down -v`)
unless you intend to re-enroll the host.

## Updates

Unzip the new package, keeping your existing `.env`, `agent.ini` and Docker
volumes. Before deploying, preview and merge any new flags from the new
`.env.example` template into your existing `.env`:

```bash
cd server
./env-migrate.sh --template .env.example --target .env --diff
./env-migrate.sh --template .env.example --target .env --write
./deploy.sh
```

Use the same commands under `agent/` for a remote agent host. The migration
tool preserves every existing value and unknown key, adds missing active
template keys with their comments, masks secret-like values in output, and
writes atomically with a timestamped backup (mode `0600`). Use `--check` for a
nonzero exit when `.env` misses template keys, or `--no-backup` to skip the
backup. `deploy.sh` warns when `.env` is behind `.env.example` but never
rewrites it automatically.

Generated Compose files reference the new digest-pinned images, so no source
checkout or image build is required on the server or agent host. Keep
`NODE_ENV=production` in `server/.env`; image references such as
`POOL_AGENT_IMAGE` update through the generated Compose file rather than
`.env`. Do not edit generated `docker-compose.yml` files directly: settings
belong in `.env` and the `.env.example` template.
