# 02 — Design (fg-104)

> **Owns:** current-state audit, design, API contract, failure modes, security
> and risks. **Not here:** requirements (`01`), verification (`03`), status.

## Current state

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Current-secret decrypt guard | yes | `GitProjectService` (`fg-95`) | result not exposed |
| Webhook schemas | yes | `openapi-spec.js` (`fg-92`) | no usability field |
| Generated client | yes | `frontend/src/api/generated/` | no field |
| Card | yes | `WebhookSettingsCard.vue` | shows "Configured" with no health signal |

## Design summary

Reuse the `decryptable()` helper: the read and rotate responses add
`currentSecretUsable` and `previousSecretUsable` (null when no previous secret
is stored). The expiry helper takes those booleans, so each response performs at
most two decrypts. Add both to the schemas, regenerate the spec/client,
normalize camel and snake case, and render one plain-text warning per unusable
secret on a configured webhook. No new query or route.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| A · additive boolean | Small, matches the guard | One field | chosen |
| B · hide `configured` when unusable | No new field | Breaks the configured contract and the rotate affordance | rejected |
| C · return an error code | More detail | Overkill for one warning | rejected |

## API contract

| Method | Path | 200 `data` |
|---|---|---|
| GET | `/git/:projectId/repo/:provider/webhook` | `GitWebhookInfo` + `currentSecretUsable: boolean`, `previousSecretUsable: boolean \| null` |
| POST | `/git/:projectId/repo/:provider/webhook/secret` | same + one-time `secret` |

The field is additive; older clients ignore it.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Older backend | field absent | normalized to `null` | card warns only on `false` | upgrade backend |
| Corrupt current ciphertext | key rotation/corruption | `currentSecretUsable: false` | unit and real-PG tests | rotate the secret |
| Corrupt previous only | manual corruption | `previousSecretUsable: false` | unit and real-PG tests | rotate or clear it |
| Extra decrypt cost | every response | at most two AES calls | expiry helper takes the booleans, no duplicate decrypt | none |
| Wrong warning on null | configured false | condition requires configured | card tests | none |

## Security considerations

- Authentication/authorization: unchanged owner/super-admin gate.
- Input validation: no new input.
- Secrets: only a boolean leaves the service; ciphertext/plaintext stay server-side.
- Audit/rate limiting: unchanged.

## Performance

At most two AES-256-GCM decrypts per settings response (current and previous);
no query or provider call. The expiry helper takes the usability booleans, so
it adds no extra decrypt.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Field false while no grace | warning only, rotate still works | warning text says rotate |
| Field absent (old backend) | no warning | nullable normalization |
| Generated vs manual nullability | generated models require `boolean`; the manual client keeps `null` | documented: backend always sends the booleans, the manual client tolerates older payloads |
| Mixed generated types | other routes unaffected | scoped schema change |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Schema/payload parity | contract drift | `openapiGitWebhookContract.test.js` |
| Warning condition | false positives | card tests |
| Secret exposure | security | payload/leak assertions |

## Rollout

Backend then frontend; additive. Rollback is a revert with no migration.
