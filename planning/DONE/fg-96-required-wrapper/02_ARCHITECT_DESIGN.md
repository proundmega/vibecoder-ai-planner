# 02 — Design (fg-96)

> **Owns:** current-state audit, design, API contract, failure modes, security
> and risks. **Not here:** requirements (`01`), verification (`03`), status.

## Current state

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Webhook component schemas | yes | `backend/src/api/openapi-spec.js` | typed (`fg-92`) |
| Route 200 wrapper | yes | `backend/src/api/git.js` | `success`/`data` optional |
| Generated spec | yes | `backend/src/api/openapi-generated.json` | optional wrapper |
| Generated client | yes | `frontend/src/api/generated/services/GitService.ts` | `success?`/`data?` |
| Runtime payload | yes | `send()` in `gitController` | already always wrapped |

**Key insight:** only the description is wrong; `send()` already returns both
fields on every 200.

## Design summary

Add `required: [success, data]` to the inline 200 response schema of the read
and rotate routes, then regenerate `openapi-generated.json` and the frontend
client. Codegen emits `success: boolean; data: GitWebhookInfo` (and
`GitWebhookSecret`). No runtime code, schema component or error response changes.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| A · add required to the two routes | Minimal, accurate | Inconsistent with other routes | chosen; D1 for the rest |
| B · repo-wide wrapper requiredness | Consistent codegen | Large diff, unverified per-route guarantees | rejected for this ticket |
| C · hand-edit generated types | No spec change | Breaks reproducibility | rejected |

## API contract

| Method | Path | 200 shape |
|---|---|---|
| GET | `/git/:projectId/repo/:provider/webhook` | `{ success: boolean, data: GitWebhookInfo }` |
| POST | `/git/:projectId/repo/:provider/webhook/secret` | `{ success: boolean, data: GitWebhookSecret }` |

Error responses are unchanged and do not use this shape.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Runtime 200 without the wrapper | a handler bypasses `send()` | consumer TypeError | both handlers use `send()`; FR1 test | revert |
| Stale generated client | spec changed without codegen | old optional types | regenerate in the PR; fg-92 NFR1 test | regenerate |
| False consistency expectation | other routes still optional | mixed generated types | D1 documents the follow-up | none |

## Security considerations

- Authentication/authorization: unchanged owner/super-admin gate.
- Input validation: no new input.
- Secrets: no schema or payload change; the rotate `secret` stays one-time.
- Audit/rate limiting: unchanged.

## Performance

Documentation only; no query, index or runtime path changes.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| 204/empty 200 path | required field missing | these routes always return a payload; checked in the controller |
| Codegen churn | unrelated diff | regenerate and inspect; only the two methods change |
| Consumer typed against optional data | compile-only change | additive strictness; runtime identical |
| Mixed strictness across services | generated types stay optional on other routes until D1 | documented and intentional; only the two webhook wrappers are strict |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Required claims | can be wrong at runtime | controller `send()` path + test |
| Generated diff | unrelated churn | only the two method signatures change |
| Reproducibility | manual edits | spec-parity test |

## Rollout

Docs/spec only; regenerate on deploy. Rollback is a revert with no migration.
