# 02 — Design (fg-89)

> **Owns:** current-state audit, design, API contract, failure modes, security
> and risks. **Not here:** requirements (`01`), verification (`03`), status.

## Current state

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Backend route/controller/service | yes | `backend/src/api/git.js`, `gitController.js`, `GitProjectService.js` | read returns only the current secret creation time |
| Database column | yes | `project_repos.webhook_previous_secret_expires_at` (`fg-72`) | value exists but is not exposed |
| Frontend API client | yes | `frontend/src/api/git.ts` | no expiry field |
| Frontend card | yes | `WebhookSettingsCard.vue` | no grace label |
| Agent code | no | checked `agent/src` | n/a |

**Key insight:** extend both existing layers with one additive response field.

## Design summary

The read query also selects the previous-secret expiry and returns it only via a
small helper that requires grace `> 0`, a stored value and a future timestamp.
The rotate statement returns the retained expiry; grace `0` or no old secret
yields `null`. The frontend normalizes both camelCase and snake_case and renders
the absolute UTC date. No new query, route, table or secret read is added.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| A · additive field on read/rotate | Reuses owner gate and card | Small contract growth | chosen |
| B · new expiry endpoint | Isolated | Extra route/auth/tests for one timestamp | rejected |
| C · client-side countdown only | No backend change | Needs the timestamp anyway | rejected; D1 may add it later |

## API contract

| Method | Path | Auth | Response | Errors |
|---|---|---|---|---|
| GET | `/api/v1/git/:projectId/repo/:provider/webhook` | JWT, owner/super admin | existing fields + `previousSecretExpiresAt: string \| null` | existing 403/404 |
| POST | `/api/v1/git/:projectId/repo/:provider/webhook/secret` | JWT, owner/super admin | existing fields + secret + `previousSecretExpiresAt: string \| null` | existing 403/404 |

The new field is nullable and additive; older clients ignore it.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Expired timestamp | grace elapsed, cleanup not run | read returns `null` | helper future check + unit/integration | none |
| Grace kill switch | env set to `0` | read/rotate return `null`; receiver rejects old key | helper grace check + regression test | re-enable grace if intended |
| Rotate with no old secret | first rotation | expiry `null` | rotate mapping test | none |
| Stale client | old frontend | field ignored | additive contract | deploy frontend |
| Secret exposure | bug in mapping | response scan | NFR1 test asserts no `previousSecret` | revert |

## Security considerations

- Authentication/authorization: existing JWT owner/super-admin gate on both routes.
- Input validation: unchanged path validation; no new input.
- Secrets: only a timestamp is exposed; ciphertext/plaintext never leaves the service.
- Audit/rate limiting: unchanged; no new provider call.
- Data exposure: dates are UTC strings; error paths unchanged.

## Performance

One existing row read/update; no extra query, index or provider call. The field
is derived from a column already present.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Timezone ambiguity | wrong display | UTC formatter + component test |
| Expired-but-stored value | stale UI | future check hides it |
| Grace toggled to `0` | UI advertises revoked secret | helper grace check + test |
| Null/old row | card crash | type/null normalization, absent-row test |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Read/rotate expiry | contract + kill switch | `gitWebhooks.test.js`, real-PG rotation |
| Secret non-disclosure | security | assert no `previousSecret` |
| Card visibility | absent branch | `webhookSettings.test.ts` |

## Rollout

Deploy backend then frontend; the field is additive. Rollback is a revert with
no migration or data cleanup.
