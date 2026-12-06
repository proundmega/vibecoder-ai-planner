# 02 — Design (fg-107)

> **Owns:** current-state audit, design, API contract, failure modes, security
> and risks. **Not here:** requirements (`01`), verification (`03`), status.

## Current state

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Usability flags | yes | `GitProjectService` (`fg-104`) | current is `false` when absent |
| Warning rows | yes | `WebhookSettingsCard.vue` | informational only |
| Rotate handler | yes | card `rotate()` | only on the main button |
| Generated models | yes | `frontend/src/api/generated/` | `boolean` non-null |

## Design summary

Return `null` for `currentSecretUsable` when the current ciphertext is absent;
mark the schema nullable and regenerate. Rotation also clears a copied previous
ciphertext that cannot decrypt, so one rotate removes both warnings instead of
carrying a corrupt value into the grace window. In the card, render one action
row when either warning is visible, calling the existing `rotate()` handler,
disabled while rotating. No new endpoint.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| A · nullable field + one shared action | Explicit absence, minimal UI | Nullable field | chosen |
| B · add `hasCurrentSecret` | No null | Two flags to combine | rejected |
| C · button inside each warning | Contextual | Duplicate actions | rejected; one row covers both |

## API contract

| Method | Path | 200 `data` |
|---|---|---|
| GET | `/git/:projectId/repo/:provider/webhook` | `currentSecretUsable: boolean \| null`, `previousSecretUsable: boolean \| null` |
| POST | `/git/:projectId/repo/:provider/webhook/secret` | same + one-time `secret` |

`currentSecretUsable` is `null` only when no current secret is stored.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Rotate fails | provider/DB error | error row | existing handler surfaces it; warning stays | retry |
| Race with load | concurrent refresh | `requestSeq` guard | existing sequencing; no new logic | none |
| Older backend | field absent | normalized to `null` | action hidden unless `false` | upgrade |
| Both warnings | current and previous corrupt | action shown once | single condition | rotate |
| Corrupt previous after rotation | old current copied into previous | response `previousSecretUsable` | rotate clears the undecryptable copy (extra UPDATE only in that case) | none |

## Security considerations

- Authentication/authorization: unchanged owner/super-admin gate.
- Input validation: no new input.
- Secrets: the action returns the new secret once through the existing panel.
- Audit/rate limiting: unchanged.

## Performance

No change to the response cost; the action reuses the rotate call.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Nullable consumer | code treats null as false | documented; generated type is `boolean \| null` |
| Double submit | two rotate calls | button disabled while `rotating` |
| Warning flicker | stale info during rotate | info updates only from the response |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Nullable semantics | API contract | unit + contract tests |
| Action visibility | false positives | card tests |
| Secret exposure | security | payload assertions |

## Rollout

Backend then frontend; additive. Rollback is a revert with no migration.
