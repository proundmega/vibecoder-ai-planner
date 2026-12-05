# 02 — Design (fg-91)

> **Owns:** current-state audit, design, API contract, failure modes, security
> and risks. **Not here:** requirements (`01`), verification (`03`), status.

## Current state

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Component schemas | yes | `backend/src/api/openapi-spec.js` | no `GitWebhookInfo`/`GitWebhookSecret` |
| Route docs | yes | `backend/src/api/git.js` | 200 has a description only |
| Generated spec | yes | `backend/src/api/openapi-generated.json` | no webhook read/rotate schema |
| Generated client | yes | `frontend/src/api/generated/` | `CancelablePromise<any>` |
| Runtime service | yes | `GitProjectService.getWebhookInfo/rotateWebhookSecret` | unchanged |

**Key insight:** the payload already has the fields; only the description layer
is missing. No runtime code changes.

## Design summary

Add two component schemas next to `GitWebhookDeliveryPage`. `GitWebhookInfo`
has the five read keys (all required, nullable date fields). `GitWebhookSecret`
repeats the read keys except `configured`, adds `secret`, and is referenced by
the rotate 200. Regenerate `openapi-generated.json` and the frontend client so
`getGitRepoWebhook` returns `{ success?, data?: GitWebhookInfo }`.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| A · component schemas + refs | Reusable, typed codegen | Two new models | chosen |
| B · inline response schemas | One file touched | Duplicated between read/rotate; no named type | rejected |
| C · keep manual frontend type only | No codegen | `fg-89` D2 gap stays; other clients untyped | rejected |

## API contract

| Method | Path | Auth | 200 `data` | Errors |
|---|---|---|---|---|
| GET | `/api/v1/git/:projectId/repo/:provider/webhook` | JWT, owner/super admin | `GitWebhookInfo` | existing 403/404 |
| POST | `/api/v1/git/:projectId/repo/:provider/webhook/secret` | JWT, owner/super admin | `GitWebhookSecret` | existing 403/404 |

`GitWebhookInfo` = `provider`, `configured`, `webhookUrl`, `createdAt`,
`previousSecretExpiresAt`. `GitWebhookSecret` drops `configured` and adds
`secret` because the rotate service does not return `configured` (the frontend
adds it client-side). Payloads are unchanged; only the description grows.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Schema drift | a payload field is added without the schema | contract test compares keys | update schema + test | none |
| Stale generated client | spec regenerated but client not | typecheck still passes on old `any` | regenerate in the same PR; D1 CI check | regenerate |
| Secret in the read schema | copy/paste from rotate | review + NFR1 test | read schema has no `secret` | revert |
| Wrapper optional | current `success?`/`data?` | codegen emits optional data | documented; D2 tracks | none |

## Security considerations

- Authentication/authorization: unchanged owner/super-admin gate.
- Input validation: no new input.
- Secrets: the read schema documents no secret; the rotate `secret` is
  described as returned once and never read back.
- Audit/rate limiting: unchanged; no provider call.

## Performance

Documentation only; no query, index or runtime path changes.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Nullable vs required confusion | clients treat null as missing | nullable keys are required in the schema |
| Codegen version drift | large unrelated diff | regenerate and inspect; only expected files changed |
| `configured` mismatch | rotate type wrong | rotate schema follows the actual service payload |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Schema/payload parity | contract drift | `openapiGitWebhookContract.test.js` |
| Generated diff | unrelated churn | diff limited to the two models, service and index |
| Secret exposure | security | read schema has no `secret` |

## Rollout

Docs/spec only; deploy or regenerate as needed. Rollback is a revert with no
migration or runtime change.
