# Vibecode AI Planner

AI-powered Kanban SaaS for managing development tasks with integrated AI agents.

**Tech stack:** Node.js/Express (backend) · Vue 3 + Vite + Pinia (frontend) · Java 17 Maven (agent compute nodes) · PostgreSQL 15 · Redis 7

## Quick Start

### Prerequisites

- Node.js 24 LTS (`nvm use` reads `.nvmrc`; Node 18 is no longer supported)
- Docker & Docker Compose (v2, `docker compose` subcommand)
- Java 17+ (optional, for agent compute nodes)

### Bootstrap and verification

On a fresh checkout:

```bash
bash scripts/bootstrap-local.sh   # Node from .nvmrc, npm ci, Cypress binary
bash scripts/verify-local.sh      # local Node/Java checks (not the full Jenkins pipeline)
```

`verify-local.sh --quick` skips coverage and the Java agent tests. `--agent`
installs missing dependencies, runs only the changed layers and requires a
changed/new test file; the coding harness uses it as
`HARNESS_VERIFY_COMMANDS='bash scripts/verify-local.sh --agent'`. The agent
layer needs Maven/JDK; missing backend/frontend dependencies are installed with
`npm ci`, so the first run needs network access. Cypress and backend integration
tests are accepted as evidence but are not run by `--agent`; Jenkins runs those
suites. Neither mode runs Docker integration, Cypress, agent packaging/image or
sandbox checks; run the Jenkins pipeline or the dedicated commands for those.

### Docker Setup (Recommended)

```bash
# Root .env and .env.local are gitignored. Start from the example:
cp .env.example .env.local   # edit .env.local with your values

# Dev mode — frontend :3000, API :3001, PG :5432
docker compose --env-file .env.local up --build

# Production-style — frontend :3002, API :3001
docker compose --env-file .env.local -f docker-compose.yml up --build

# With PgAdmin (dev only) — available at :5050
docker compose --env-file .env.local --profile dev up --build
```

**Service URLs:**

| Service | Dev | Production |
|---------|-----|------------|
| Frontend | http://localhost:3000 | http://localhost:3002 |
| Backend API | http://localhost:3001 | http://localhost:3001 |
| PostgreSQL | localhost:5432 | localhost:5432 |
| PgAdmin | localhost:5050 | N/A |
| API Docs | http://localhost:3001/api/docs | http://localhost:3001/api/docs |

### Manual Setup

```bash
# Start infrastructure (password must match the backend DATABASE_URL below)
docker compose --env-file .env.local --profile dev up postgres redis

# Activate the Node version from .nvmrc
nvm use

# Backend
cd backend
cp .env.example .env        # configure .env
npm ci
npm run db:migrate           # run database migrations
npm run dev                  # API :3001, uses `node --watch`

# Frontend (new terminal)
cd ../frontend
cp .env.example .env.local   # configure .env.local
npm ci
npx cypress install          # npm 11 does not run Cypress's download script
npm run dev                  # Vite :3000, proxies /api → :3001

# Agent (new terminal, Java 17 required)
cd ../agent
cp .env.example .env
mvn package -DskipTests
java -jar target/agent-1.0.0.jar
```

`POSTGRES_PASSWORD` in the root `.env.local` and the password in
`backend/.env`'s `DATABASE_URL` must match (`changeme` in the examples).
Local Cypress needs Chrome/Chromium and Xvfb; `bootstrap-local.sh` reports
both, and the Docker Cypress image is the fallback when they are unavailable.

## Environment Variables

### Root `.env.local` (Docker)

Required for `docker compose --env-file .env.local up`:

| Variable | Description | Default |
|----------|-------------|---------|
| `POSTGRES_PASSWORD` | PostgreSQL password | `changeme` |
| `JWT_SECRET` | JWT signing secret | `super-secret-key-change-in-production-use-envsubst` |
| `PGADMIN_PASSWORD` | PgAdmin password | `changeme` |
| `ENCRYPTION_KEY` | 64 hex chars for AES-256 | `0123456789abcdef...` |

The complete Docker Compose-interpolated server reference — including every
`MANAGER_*`, `SANDBOX_*`, `POOL_*`, `AGENT_*`, `GIT_*` and CI setting with its
explanation and default — lives in `.env.example`. The equivalent agent
Compose reference is in `agent/.env.example`.

### Updating an existing `.env`

When a release adds or changes flags, merge the new template into your existing
env file instead of copy/pasting by hand:

```bash
# root local development env
bash scripts/env-migrate.sh --template .env.example --target .env.local --diff
bash scripts/env-migrate.sh --template .env.example --target .env.local --write

# remote agent checkout (or from a deployment package's agent/ directory)
bash scripts/env-migrate.sh --template agent/.env.example --target agent/.env --diff
bash scripts/env-migrate.sh --template agent/.env.example --target agent/.env --write
```

The tool previews by default, preserves existing values and unknown keys, adds
missing active template keys with their comments, masks secret-like values in
output, and atomically writes mode `0600` with a timestamped backup (`--check`
exits 1 when migration is needed; `--no-backup` skips the backup). Generated
deployment packages ship the same tool as `server/env-migrate.sh` and
`agent/env-migrate.sh`; `deploy.sh` warns when `.env` is behind `.env.example`
but never rewrites it.

Operator settings belong in `.env` files, not direct edits to
`docker-compose.yml`/`agent/docker-compose.yml` (generated deployment Compose
files are overwritten on each release). New flags must be documented in
`.env.example` and interpolated as `${VAR:-default}`; `verify-local.sh` runs
the migration tests and `scripts/check-env-policy.js` to enforce that contract.

### Backend `.env`

| Variable | Description | Default |
|----------|-------------|---------|
| `NODE_ENV` | Environment | `development` |
| `PORT` | API port (1–65535) | `3001` |
| `DATABASE_URL` | PostgreSQL connection string | `postgresql://postgres:changeme@localhost:5432/vibecode` |
| `JWT_SECRET` | JWT signing secret | _(required)_ |
| `TOKEN_EXPIRY_MINUTES` | JWT token expiry (minutes, 1–10080) | `30` |
| `DATABASE_POOL_MAX` | Max DB pool connections (1–1000) | `20` |
| `DATABASE_IDLE_TIMEOUT_MS` | Pool idle timeout (1–3600000) | `30000` |
| `DATABASE_CONNECTION_TIMEOUT_MS` | Connection timeout (1–600000) | `5000` |
| `DATABASE_MAX_USES` | Max connections uses before recycle (1–1000000) | `10000` |
| `REQUEST_TIMEOUT_MS` | Request timeout (1000–600000) | `30000` |
| `SLOW_REQUEST_THRESHOLD_MS` | Slow request log threshold (1–600000) | `5000` |
| `ALLOWED_ORIGINS` | CORS origins (comma-separated) | `http://localhost:3000,http://localhost:3002` |
| `DOCKER_API_URL` | Docker socket URL | `http://docker-proxy:2375` |
| `ENCRYPTION_KEY` | 64 hex chars for AES-256 | _(required)_ |
| `PROVIDER_DEFAULT_TEMPERATURE` | Sampling temperature for registry-resolved providers (empty/invalid → 0.1) | `0.1` |
| `GITHUB_AUTH_MODE` | `app` (GitHub App installation tokens) or `pat` | `app` |
| `GITHUB_APP_ID` | GitHub App id | _(app mode)_ |
| `GITHUB_APP_PRIVATE_KEY` | PEM value, `\n`-escaped PEM, or `file:/path/to/key.pem` | _(app mode)_ |
| `GITHUB_APP_INSTALLATION_ID` | Single-tenant/dev installation fallback | _(none)_ |
| `GITHUB_TOKEN_TTL_SECONDS` | Client-side cap for installation tokens (60–3600) | `3600` |
| `ALLOW_PAT` | Enables the stored-PAT fallback in `pat` mode | `false` |
| `GIT_WEBHOOKS_ENABLED` | Signed Git webhook receiver (`true`/`false`; blank = on outside production) | _(auto)_ |
| `GIT_WEBHOOK_BASE_URL` | Public receiver base URL used in rotate/read responses | _(request host)_ |
| `GIT_WEBHOOK_RECEIVED_STALE_SECONDS` | Age before an unprocessed `received` delivery is retried (0–604800) | `300` |
| `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS` | Days to retain accepted webhook deliveries (0–36500; `0` keeps them) | `90` |
| `GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS` | Seconds between retention passes (60–604800) | `21600` |
| `GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE` | Rows deleted per batch (1–1000) | `1000` |
| `GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES` | Batches per pass (1–20) | `20` |
| `GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD` | Consecutive failed passes before alerting (1–100) | `3` |
| `ARTIFACT_RETENTION_INTERVAL_SECONDS` | Seconds between per-project artifact retention passes (0 disables; otherwise 60–604800) | `21600` |
| `ARTIFACT_RETENTION_BATCH_SIZE` | Artifacts processed per batch (1–1000) | `500` |
| `ARTIFACT_RETENTION_MAX_BATCHES` | Batches per project/class per pass (1–100) | `20` |
| `ARTIFACT_RETENTION_MAX_PROJECTS` | Projects per pass (1–1000) | `100` |
| `GIT_WEBHOOK_SECRET_GRACE_SECONDS` | Seconds the previous webhook secret remains valid after rotation (`0–2592000`; `0` disables) | `86400` |
| `GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS` | Seconds between expired previous-secret cleanup passes (60–604800) | `86400` |
| `GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE` | Rows cleared per cleanup batch (1–1000) | `1000` |
| `GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES` | Batches per cleanup pass (1–20) | `20` |
| `REDIS_URL` | Redis connection | `redis://localhost:6379` |
| `REDIS_PREFIX` | Redis key prefix | `vibecode:` |
| `METRICS_TOKEN` | Auth token for `/metrics` endpoint | _(none = no auth)_ |
| `LOG_LEVEL` | Winston log level | `info` |
| `AGENT_ENROLLMENT_TOKEN_TTL_SECONDS` | Join-token lifetime | `900` |
| `AGENT_ACCESS_TOKEN_TTL_SECONDS` | Node access-token lifetime | `3600` |
| `AGENT_REFRESH_TOKEN_TTL_DAYS` | Refresh-token lifetime | `30` |
| `AGENT_REFRESH_REPLAY_CACHE_SECONDS` | Idempotent refresh replay window | `60` |
| `ALLOW_INSECURE_AGENT_ENROLLMENT` | Allow non-TLS enrollment for local testing | `0` |
| `TRUST_PROXY` | Express trust proxy: `1` (one hop), `true`, or IP/CIDR list | _(unset)_ |

Validated integer settings reject non-numeric, negative or out-of-range values at startup; each key has an explicit range. Agent-side `FIX_*` settings are validated by the agent.

### Frontend `.env.local`

| Variable | Description | Default |
|----------|-------------|---------|
| `VITE_API_URL` | Backend API URL | `http://localhost:3001` |

### Agent `.env` (Java)

The agent is configured through node enrollment plus the supervisor's runtime
declaration. A node needs `BACKEND_URL`, a persistent `AGENT_CREDENTIALS_FILE`
(required; enrollment fails without it), a one-time `ENROLLMENT_TOKEN` on first
boot and a `SUPERVISOR_CONFIG` runtime declaration. The operator no longer
configures a static project or role: the supervisor injects
`AGENT_RUNTIME_ID`, `AGENT_ROLE`, `AGENT_LLM_MODEL`, `AGENT_EFFORT` and the
project from the runtime declaration, and the backend authorizes the project.
`PROJECT_ID` / `AGENT_PROJECT_ID` remain an optional project hint, and
`REPO_OWNER` / `REPO_NAME` an optional build fallback. Provider credentials and
models come from the backend registry; `AI_*` variables are development
fallbacks only. Reviewer runtimes always use the read-only OpenCode
harness reviewer (comment-only review plus attestation, never direct `done`).

See [`agent/ENROLLMENT.md`](agent/ENROLLMENT.md) for the enrollment walkthrough
and [`agent/README.md`](agent/README.md) for the full node, supervisor and
fallback variable reference, deployment topologies, the runtime declaration and
the build/run commands. Harness (`HARNESS_*`) variables are listed in the
`Agent harness (fg-30)` section of [`AGENTS.md`](AGENTS.md).

The agent starts an isolated OpenCode server session (`opencode serve`), lets it
read/edit/test the cloned workspace, then verifies and publishes the diff itself. The harness is *denied* commit/push/merge by policy
and the supervisor owns publishing, but bash rules are defense-in-depth rather
than a security boundary: the supervisor also sanitizes child environments,
disables project config (`OPENCODE_DISABLE_PROJECT_CONFIG`), restores a trusted
`.git/config` before publishing, disables hooks, and parses `git status -uall -z`
so untracked directories cannot hide protected files.

The harness requires OpenCode 1.x (the Docker image pins `1.19.5`). A local
`opencode` from `PATH` must speak the v1 server API.

Verification and harness children receive proxy/registry variables only after
URL userinfo is stripped, and `MAVEN_OPTS` is not inherited. Authenticated
enterprise proxies must therefore be configured at the network/container layer
rather than through supervisor credentials. Private npm registries follow the
same rule: prefer a pull-only registry proxy for untrusted sandboxes; a mounted
`.npmrc` must be read-only and pull-only, and registry tokens must not enter the
supervisor environment.

### Runtime Flags

| Variable | Where | Description |
|----------|-------|-------------|
| `METRICS_TOKEN` | Backend | If set, `/metrics` endpoint requires `X-Metrics-Token` header. If unset, no auth required. |
| `NODE_ENV=test` | Backend | Skips server listen; supertest uses the app directly. Also disables Prometheus default metrics collection. |

### Health Check Logging

Docker health checks use `wget --spider` (frontend) and `curl -f` (backend) to avoid noisy access logs. Health check endpoints (`/api/health`, `/api/version`) are automatically skipped by the backend request logger. The `docker-proxy` service logs are from a third-party image and cannot be suppressed from this project.

## Project Structure

```
vibecode/
├── backend/src/
│   ├── index.js            → Express app (exports for testing)
│   ├── api/
│   │   ├── routes.js       → /health, /version, /docs, /metrics, /auth/*, /v1/*
│   │   ├── v1/index.js     → 25 route modules (29 router.use mounts) + inlined template/attachment/planning/ip-whitelist routes
│   │   └── terminal.js     → WebSocket terminal proxy
│   ├── middleware/         → auth, permissions, validate (Joi), cors, rate limiter, CSP, requestId, error handler, timeout, slow request logger
│   ├── services/           → 44 business logic services
│   ├── controllers/        → 11 request handlers
│   ├── models/             → approval, project, ticket, user
│   ├── migrations/         → 59 registered SQL files + 1 data migration (schema_migrations ledger)
│   ├── validators/         → Joi schemas
│   ├── db.js               → pg Pool (DATABASE_URL)
│   └── utils/logger.js     → Winston logger
├── frontend/src/
│   ├── App.vue             → Root component with RateLimitBanner
│   ├── stores/             → Pinia stores (auth, rateLimit)
│   ├── api/
│   │   ├── client.ts       → Native fetch (NOT axios)
│   │   └── generated/      → TS types via openapi-typescript-codegen
│   ├── router/             → Vue Router with auth guards
│   ├── views/              → Pages (Dashboard, ProjectDetail, TicketBoard, etc.)
│   └── components/         → Reusable components
├── agent/                  → Java 17 Maven, shaded JAR, eclipse-temurin Docker
├── planning/               → Planning suites (bp-XX/, bt-XX/, fg-XX/) + templates
│   ├── DONE/               → Completed planning suites
│   ├── archived/           → Archived planning suites
│   └── TICKETS.txt         → Active tickets
├── docker-compose.yml      → Production compose
├── docker-compose.override.yml → Dev overrides (ports, volumes)
└── .env.example            → Root env template (copy to .env.local)
```

## Development Commands

### Backend (from `backend/`)

```bash
npm run dev          # node --watch src/index.js → :3001
npm start            # production start (no watch)
npm test             # Jest unit tests
npm run test:coverage # Jest with Istanbul coverage (60% threshold)
npm run test:integration # Real PG integration tests
npm run lint         # ESLint flat config
npm run db:migrate   # Apply migrations
npm run db:reset     # Same as migrate
npm run generate:spec # Generate OpenAPI spec from JSDoc
```

### Frontend (from `frontend/`)

```bash
npm run dev          # Vite :3000, proxies /api → :3001
npm run build        # Production build
npm run preview      # Preview production build
npm run lint         # ESLint
npm test             # Vitest (watch mode)
npm test -- --run    # Vitest (CI mode, no watch)
npm run test:coverage # Vitest with coverage (60% threshold)
npm run typecheck    # vue-tsc --noEmit (strict mode)
npm run generate:api # Generate TS API client from OpenAPI spec
npm run cypress:e2e  # Cypress E2E tests (headless)
npm run cypress:component # Cypress component tests
npm run cypress:all  # Run all Cypress tests
```

### Docker

```bash
docker compose --env-file .env.local up --build                        # Dev mode
docker compose --env-file .env.local -f docker-compose.yml up --build  # Production ports
docker compose --env-file .env.local --profile dev up                  # Includes PgAdmin
docker compose --env-file .env.local down -v                           # Stop and remove volumes
```

### Registry release and deployment package

`scripts/publish-release.sh` builds the backend, frontend, agent, sandbox and
proxy images, pushes them to the Gitea container registry, resolves their
`@sha256` digests and writes a small deployment ZIP (`dist/release/`). The ZIP
contains `server/` and `agent/` folders with digest-pinned Compose files and
`deploy.sh` scripts so a server or remote agent host does not need a source
checkout to deploy:

```bash
docker login 192.168.3.51:3300 -u gitadmin
scripts/publish-release.sh --registry 192.168.3.51:3300 --namespace gitadmin
```

In Jenkins, run the PR/branch build with `REGISTRY_RELEASE=true` to build, push
and archive the `vibecode-deploy-<tag>.zip` artifact. The registry host,
namespace and credential ID are fixed in the Jenkinsfile; only the release tag
is a validated build parameter. The package README covers `.env` setup,
registry trust and first-boot agent enrollment. The remote agent package is
host-mode-only (trusted repositories only); Docker-mode sandboxing is not
packaged for remote agents.

## API

All responses: `{ success: boolean, data: ..., requestId?: string }` or `{ success: false, error: { code, message } }`

**Endpoints:**

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/health` | None | Health check (DB connectivity) |
| GET | `/api/version` | None | API version info |
| GET | `/api/docs` | None | Swagger UI |
| GET | `/api/openapi.json` | None | Raw OpenAPI spec |
| GET | `/metrics` | Optional | Prometheus metrics (METRICS_TOKEN) |
| POST | `/api/auth/register` | None | Register (3/60s rate limit) |
| POST | `/api/auth/login` | None | Login (5/60s, lockout after 10 failures) |
| GET | `/api/auth/me` | JWT | Current user info |
| GET/POST/DELETE | `/api/v1/user/api-tokens/*` | JWT | Scoped, expiring personal API tokens (raw token shown once, only SHA-256 stored) |
| GET/POST | `/api/v1/projects/*` | JWT | Project CRUD |
| GET/POST/PUT/DELETE | `/api/v1/tickets/*` | JWT | Ticket CRUD + status transitions |
| GET/POST/PATCH | `/api/v1/agent-nodes/*` | JWT / node token | Node fleet management, enrollment and runtime heartbeat |
| GET | `/api/v1/admin/retention/health` | JWT (super_admin) | Read-only webhook-retention health: config, inventory, last success/streak and active alerts |
| POST | `/api/v1/providers/resolve` | JWT | Resolve a verified registry model by role or phase |

**Auth:**
- User auth: JWT via `Authorization: Bearer <token>` header, or a scoped personal API token (`pat_...`, same header). Token management (`/api/v1/user/api-tokens`) requires a JWT login session; `read` scopes allow GET/HEAD/OPTIONS and `write` scopes allow mutating methods.
- Node/runtime auth: `X-API-Key` with a node access token plus `X-Agent-Runtime`; legacy static agent API keys are removed

**Rate limiting:**
- `/api/auth/register`: 3 requests per 60 seconds
- `/api/auth/login`: 5 requests per 60 seconds, lockout after 10 failures (15 min)
- `/api/auth/me`: 30 requests per 60 seconds

**Provider resolution:** `POST /api/v1/providers/resolve` selects a verified registry model by `role` (`worker`/`reviewer`/`planner`) or `phase` (`planning`→planner, `review`→reviewer, otherwise worker). Legacy `labels`/`priority` fields are ignored; fg-38 owns routing policy.

**Ticket status transitions:** `backlog → in_progress → review → done` (review can go back to backlog, in_progress can go back to backlog). `done` is terminal.

**Permissions:** 26 permissions across 4 roles: `user` (9), `member` (18), `project_admin` (20), `super_admin` (26).

## Testing

### Backend (Jest)

- Test files: `src/__tests__/*.test.js` + `src/middleware/*.test.js`
- `setupFilesAfterEnv`: `src/__tests__/jest.setup.js` — mocks pg, winston, bcryptjs, uuid, jsonwebtoken
- Integration tests: `jest.integration.config.js` — real PG, `maxWorkers:1`
- Bash integration suite: `integration-test/run.sh` — curl against Docker containers

### Frontend (Vitest + Cypress)

- 66 unit test files / 574 tests in `src/__tests__/`
- 7 Cypress E2E specs + 7 component specs in `cypress/`
- Contract test: `src/__tests__/api-contract.test.ts`

### Coverage threshold (60%)

Both backend and frontend enforce a 60% minimum coverage (lines, functions, branches, statements) in CI.

### Bug fix protocol

Every fix **must** include a regression test:
- Route bugs: `supertest` in `src/__tests__/`
- Service/controller bugs: extend unit tests with existing Jest mocks
- Frontend bugs: extend Vitest tests in `src/__tests__/`

**Test order after fix:**
1. Layer you changed: `npm test` (backend) or `npm test -- --run` (frontend)
2. Other layer: `npm test -- --run` (frontend) or `npm test` (backend)
3. Integration: `npm run test:integration` → `bash backend/integration-test/run.sh`

## CI/CD

Jenkins (`Jenkinsfile`):

```
checks (parallel):
  backend:       npm ci → lint → syntax check → helper unit tests → coverage (runs the unit tests)
  frontend:      npm ci → lint → typecheck → coverage (runs the unit tests) → build
  contract test: vitest run api-contract.test.ts (reuses the frontend node_modules)
  agent:         mvn package (runs the tests) → agent image build
cypress:         docker compose (e2e overlay) → cypress/included runs e2e + component
integration:     docker compose up → Jest integration tests → bash integration tests
fleet clean cut: fresh vibecode_fg54_cut DB → fleet-clean-cut.sh (REQUIRE_FLEET_SCHEMA=1)
sandbox job:     build sandbox/proxy images → real-Docker integration suite
cleanup job:     Jenkinsfile.cleanup → label/age-scoped orphan GC (dedicated host)
```

Code/config/CI changes run the full pipeline. A planning/docs-only PR (see
`scripts/ci-docs-only.sh` for the allowlist) runs the planning and PR
whitespace checks; docs asserted by tests (`README.md` and the fg-35/bp-135
runbooks) run the full pipeline. The backend job uses a real PostgreSQL service
container. If Jenkins
runs in a container, `agent/scripts/sandbox-ci-env.sh` maps the workspace to the
Docker host path; set `JENKINS_HOST_HOME` when the mount cannot be discovered
(the identity fallback warns). It only maps workspaces under `JENKINS_HOME`; a
workspace outside that root is left unchanged.

BP-135 adds a scoped cleanup path. The pipeline tears down its own Compose
project before `cleanWs()` and removes only its job/build image tag; Compose
project names include the branch, job and build, and post cleanup is scoped by
`CI_JOB` plus the build ID because build numbers are unique only within a job.
The scheduled `Jenkinsfile.cleanup` job (pinned to the `vibecode-ci-docker`
node) is job-agnostic and removes only positively labelled, age-scoped
resources.
`CI_IMAGE_GRACE_HOURS` (default 24), `CI_CONTAINER_GRACE_HOURS` (2) and
`CI_BUILD_GRACE_HOURS` (6) control retention. Cleanup never runs a broad
`docker system prune`, never removes the local-dev `vibecoder-ai-planner`
project, shared volumes or the shared `:ci` image aliases. See
`planning/DONE/bp-135-ci-docker-resource-cleanup/05_RUNBOOK.md` for provisioning,
the one-time legacy inventory and rollback.

### GitHub App credentials (fg-35)

Publishing uses a repo-scoped GitHub App installation token by default. The
agent requests it from `POST /api/v1/github/:projectId/token`, keeps it in
memory and refreshes it before expiry; it is never written to `.git/config`,
argv, logs or the model prompt. Projects are mapped to an installation with
`PUT /api/v1/github/:projectId/installation`. The stored PAT is only used when
both the backend and agent set `GITHUB_AUTH_MODE=pat` and `ALLOW_PAT=true`
(local development). See
`planning/DONE/fg-35-github-app-credentials/05_RUNBOOK.md` for registration,
rotation, revocation and rollback.

### Credential hygiene and rotation (fg-148)

The safe defaults are GitHub App mode (`GITHUB_AUTH_MODE=app`) and
`ALLOW_PAT=false` on the backend and agent; the root/backend/agent
`.env.example` files and local Compose override use these defaults. PAT or
shared-token mode is an explicit local-development-only opt-in (`GITHUB_AUTH_MODE=pat`
+ `ALLOW_PAT=true` on both sides) and must never be used for shared or
production deployments.

Run the Jenkins CI broker with a dedicated per-project Jenkins service account:
only `Overall/Read` (for CSRF crumb), `Job/Read` and `Job/Build` on the
allowlisted project job/folder. Never grant `Overall/Administer`, Script Console,
Credentials, Nodes, Plugins or unrestricted job access. Onboarding uses a
separate/folder-scoped account with only the target job/folder Create/Configure
(and explicit Delete) permissions; never reuse a human/admin token. Disposable
local smoke fixtures can be written with `scripts/jenkins/write-pilot-fixtures.sh`
(PAT mode is refused unless `--allow-local-pat` or `ALLOW_LOCAL_PAT=1` is set;
output files are mode `0600` and token fields are redacted).

Run `bash scripts/check-credential-hygiene.sh` (also wired into
`scripts/verify-local.sh`) to scan tracked files for committed `.env` files,
private keys and credential-shaped tokens, and to verify example env defaults.
It allows synthetic test/fixture paths, prints only `path:line: rule` with
matched values redacted, and exits non-zero on findings.

Rotation/cleanup checklist (details in
`planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md`): rotate the
Jenkins service-account token and provider API key, rotate/revoke GitHub App
keys or local-only PATs, verify old credentials fail (401/revoked) while the
new ones pass `POST /ci-config/test` and an exact-SHA validation build, then
remove disposable smoke PRs/branches/projects, temporary jobs and local
refresh/fixture/backup state. Never print or commit secrets during rotation.

## Planning

Planning suites live in `planning/`:
- `bp-XX-*` — Bug fixes / improvements
- `bt-XX-*` — Test backfill
- `fg-XX-*` — Feature groups
- `DONE/` — Completed suites
- `archived/` — Archived suites
- `PENDING.txt` — Active ticket queue (canonical)

Each suite uses the **light** `00_ARCHITECT_CHECKLIST.md` + `03_ARCHITECT_IMPLEMENTATION.md` templates by default. Add `01_ARCHITECT_REQUIREMENT.md` and `02_ARCHITECT_DESIGN.md` for `high`-risk or multi-layer work; `04_SPECIFICATION.md` and `05_RUNBOOK.md` are optional. See `planning/README.md` for document ownership and rules, and `planning/ENGINEERING_STANDARDS.md` for repo-wide engineering conventions.

The review policy defines the target formal gates before merge: deterministic check → **pre-implementation risk review** (assumptions, failure modes, security considerations, change impact) → independent review → fixer → **requirement traceability** (requirement → code → test → verification evidence) → human approval. The risk review is owned by `fg-45`; traceability is owned by `fg-51`. Layers 2 and 6 are policy targets until those tickets land; until then they are applied manually.

## Migration System

Migrations are SQL files in `backend/src/migrations/`, applied by `src/migrations/apply.js` in **array order** (not numeric). 59 SQL files are registered plus one data migration (`migrate_provider_api_keys.js`). Applied files are recorded in the `schema_migrations` ledger, so a re-run executes only files that are not recorded and each SQL file is recorded in the same transaction as its statements. A ledger-less post-cut database is baselined only through 059, so newer additive migrations (060+) still run. Notable ordering:
- 057 (the agent-fleet clean cut) is registered after 059 despite its number
- 011/012 appear after 014
- 020 appears after 018 (no 019)
- 031 has two registered files
- `029_data_migrate_provider_api_keys.sql` (and its rollback) exists on disk but is **not** in the apply array; the registered file is `029_provider_config_api_key.sql`

Each registered SQL has a `_rollback.sql` counterpart.

## Contributing

1. Read `AGENTS.md` for full guidelines and gotchas
2. Read `ai/CODING.md` for coding principles
3. Check `planning/TICKETS.txt` for active work
4. Check `PENDING.txt` for unimplemented planning suites
5. Scan `Out of Scope` sections in `planning/DONE/` for deferred improvements (goldmine)
6. Ensure all tests pass before pushing
7. Every fix must include a regression test

## License

MIT
