# 02 — Design (fg-141)

## Current state

`docker-compose.yml` defines `api` and `manager` environment lists. The API
already accepts `CI_INTEGRATION_ENABLED`, `CI_ALLOW_PRIVATE_HOSTS` and CI
timeouts, but no Compose entry forwards them. `manager` lacks both the CI
variables and `ENCRYPTION_KEY`. The live smoke required
`/tmp/opencode/fg140-pilot-override.yml` to add them.

## Design

Add explicit environment entries to `api` and `manager`:

- `CI_INTEGRATION_ENABLED=${CI_INTEGRATION_ENABLED:-false}`
- `CI_ALLOW_PRIVATE_HOSTS=${CI_ALLOW_PRIVATE_HOSTS:-0}`
- `CI_REQUEST_TIMEOUT_MS`, `CI_MAX_RESPONSE_BYTES`, `CI_MAX_LOG_BYTES`,
  `CI_BUILD_TIMEOUT_SECONDS`, `CI_QUEUE_TIMEOUT_SECONDS`,
  `CI_RECONCILE_INTERVAL_SECONDS`, `CI_TRIGGER_RATE_LIMIT_PER_MINUTE`
  with defaults matching the service code.
- `manager`: `ENCRYPTION_KEY=${ENCRYPTION_KEY}` alongside the CI variables.
- Manager scheduler honors `CI_RECONCILE_INTERVAL_SECONDS` for the
  `ci_build_reconcile` job (default 30s); the ticker runs at the shortest
  configured cadence while other jobs remain on `MANAGER_JOB_INTERVAL_MS`.

Update `.env.example` with the documented CI block and empty/disabled defaults.
Update `fg-140` runbook to remove the need for an override file and explain
`CI_ALLOW_PRIVATE_HOSTS=1` for LAN Jenkins only. Keep Compose values as
interpolation so no secrets enter git.

## Failure modes and recovery

| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| CI enabled but manager missing key | Reconcile errors logged with decryption failure | Compose test asserts key forwarding; manager smoke | Set `ENCRYPTION_KEY` consistently and restart manager |
| Private Jenkins URL rejected | `UNSAFE_BASE_URL` / `CI_UNAVAILABLE` | Default private-host opt-in remains off; explicit override documented | Set `CI_ALLOW_PRIVATE_HOSTS=1` only for trusted LAN Jenkins |
| CI accidentally enabled by default | Existing projects gain unexpected checks | Default false in Compose and tests | Leave unset or set `CI_INTEGRATION_ENABLED=false` |

## Security considerations

- Use env interpolation, never literal credentials in Compose.
- Keep private-network Jenkins access opt-in and scoped to the backend/manager
  network; never add Jenkins to the sandbox allowlist.
- Manager receives only the encryption key, not Jenkins credentials; it decrypts
  on demand through existing storage helpers.

## Rollout

Ship with disabled defaults. Enable in a staged stack, run a reconcile smoke,
then document production values. Roll back by removing/overriding the Compose
entries or setting `CI_INTEGRATION_ENABLED=false`; no migration rollback is
needed.
