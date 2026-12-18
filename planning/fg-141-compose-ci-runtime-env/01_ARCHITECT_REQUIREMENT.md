# 01 — Requirements (fg-141)

## Problem

`docker-compose.yml` does not pass the CI integration environment variables to
the `api` or `manager` services, and `manager` does not receive
`ENCRYPTION_KEY`. Reconciliation in a stock deployment therefore cannot decrypt
stored Jenkins credentials, and operators must maintain a local override file.

## Goals and non-goals

**Goals:** expose all supported CI runtime settings to the API and manager with
safe disabled defaults; give the manager the encryption key through existing
Compose secret interpolation; document the settings in `.env.example` and the
CI runbook.

**Non-goals:** changing CI broker behavior, adding new CI providers, enabling
CI by default, adding health/readiness metrics (`00` D1), or changing secret
storage.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Compose interpolation with `--env-file` is the deployment source for `ENCRYPTION_KEY` and `CI_*`. | Operators would need another config mechanism. | `docker compose config` assertion in tests. | open |
| A2 | The manager runs the same backend image and accepts the same CI env contract as the API. | A separate manager configuration loader is needed. | Manager config smoke and reconcile tests. | open |
| A3 | Disabled CI defaults preserve existing deployments without Jenkins config. | Enabling by default would change legacy behavior. | Default-off compose tests and existing regression suites. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Root `docker-compose.yml` forwards documented CI settings to `api` and `manager` with safe defaults (`CI_INTEGRATION_ENABLED=false`, request/response/log/timeout/queue/reconcile/rate-limit settings, and explicit private-host opt-in). | A Compose config test asserts every expected variable and default is present for both services. |
| FR2 | `manager` receives the same `ENCRYPTION_KEY` interpolation as the API so `ci_build_reconcile` can decrypt project Jenkins credentials. | Compose config test asserts `ENCRYPTION_KEY` is forwarded; a manager reconcile test succeeds with the configured key. |
| FR3 | `.env.example` and the Jenkins CI runbook document the CI variables, disabled default, private-host opt-in and reconcile interval. | Documentation test or explicit checklist verifies every compose variable is documented and no secret value is committed. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | No secret literal is added to Compose or docs; `ENCRYPTION_KEY` and other secrets use interpolation only. | Compose diff/test rejects literal keys and checks variable references. |
| NFR2 | With CI disabled, no CI network calls, reconciler work or gate requirements run. | Existing disabled-config tests plus Compose default assertion pass. |

## In scope

- `docker-compose.yml` environment entries for `api` and `manager`.
- `.env.example` and `planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md` docs.
- Compose contract tests.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | None; runtime env only. | Compose test |
| Database/migrations | None. | — |
| Frontend | None. | — |
| Agent/harness | None. | — |
| Permissions/auth | No new permission; encryption key reaches the manager through existing Compose interpolation. | Compose test, security review |
| Background jobs/external calls | Manager CI reconcile becomes operational in stock Compose. | `CiBuildReconciler`, manager job tests |
| Downstream tickets | Complements `fg-146`, `fg-147` and production rollout notes in `fg-140`. | Cross-reference only |
| Rollback | Revert Compose entries; CI defaults off and no schema changes. | `02` Rollout |

## Out of scope

- Runtime health diagnostics, metric counters and per-project env generation —
  see `00` D1 and `fg-140` deferred register.

## Dependencies

- Depends on: `fg-140`, `fg-145`.
- Blocks: stock Compose rollout validation in `fg-149`.
