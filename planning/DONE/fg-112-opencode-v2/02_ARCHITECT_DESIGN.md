# 02 — Design (fg-112)

> **Owns:** current-state audit, V2 contract, design, failure modes, security
> and rollout. **Not here:** requirements (`01`), verification (`03`), status.

## Current state

| Area | 1.19.5 (current) | 2.4.5 (target) |
|---|---|---|
| Base path | `/` | `/api` |
| Create session | `POST /session {title}` → `{id}` | `POST /api/session {title}` → `{data:{id}}` |
| Prompt | `POST /session/:id/message {parts:[...]}` | `POST /api/session/:id/prompt {text}` |
| Events | `GET /event`, `message.part.updated`, `session.idle` | `GET /api/event`, `session.text.*`, `session.tool.*`, `session.execution.*`, `session.idle` |
| Delete | `DELETE /session/:id` | `DELETE /api/session/:id` (204) |
| Diff | `GET /session/:id/diff` | `GET /api/session/:id/diff` |
| Permission | `/session/:id/permissions/:id` | `/api/session/:id/permission/:requestID/reply` `{decision}` |
| Question | `/question/:id/reply` | `form` endpoints (D1) |
| Tools | `~/.config/opencode/tools/*.ts` | `~/.config/opencode/plugins/*.ts` (auto-discovered) |

The V2 live session proved `@ai-sdk/openai`, the free model and a tool loop
work; `session.text.ended` carries the full assistant text.

## Design summary

- Add an `OpenCodeApi` mode (`LEGACY`/`V2`) read from
  `HARNESS_OPENCODE_API`; default `LEGACY` to preserve the pinned image.
- `apiPath()` prefixes `/api` in V2; each client method branches on the mode
  for its path/payload/response shape.
- Normalize V2 events inside `dispatch` before constructing `HarnessEvent`:
  emit the legacy-shaped `message.part.updated` for `session.text.ended`,
  `session.idle` for success/idle, `session.error` for failed/interrupted,
  `tool` for `session.tool.*`, and `permission.asked` for permissions. The
  existing `HarnessPromptRunner`/`Transcript`/`QuestionBridge` are unchanged.
- Install the guarded tools in `~/.config/opencode/plugins/harness-tools.ts`
  (V2 auto-discovery) as well as the legacy `tools/`; no `plugins` config
  entry is required (verified live).
- Set `OPENCODE_VERSION=2.4.5` and `HARNESS_OPENCODE_API=v2` in the agent
  image; keep the legacy default elsewhere.

## Event normalization

| V2 event | Normalized event | Fields |
|---|---|---|
| `session.text.ended` | `message.part.updated` | `data.text`, `data.assistantMessageID` → `properties.part` |
| `session.execution.succeeded`, `session.idle` | `session.idle` | `data.sessionID` |
| `session.execution.failed`, `session.execution.interrupted` | `session.error` | `data` |
| `session.tool.*` | `tool` | `data` |
| `permission.asked` | `permission.asked` | `data.id`/`requestID` |

`session.text.delta` is ignored because `ended` has the full text. The
transcript's message selection is preserved.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| Version detection | No env | Fragile with custom binaries | rejected; D2 |
| Always V2 | One path | Breaks the pinned 1.19.5 image | rejected |
| Opt-in mode | Safe rollout, legacy tests | Two paths to maintain | chosen |

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test |
|---|---|---|---|
| Wrong mode | V2 with legacy paths | 405/404 | `HARNESS_OPENCODE_API` contract; V2 test |
| SSE disconnect | server restart | `onFailure` | existing reconnect/terminal timeout; V2 test |
| No terminal event | mapping miss | prompt timeout | error event mapping; test |
| Plugin not loaded | wrong dir/API | tool call error | plugin contract test; live E2E |
| Secret leak | config/log | redaction tests | key stays a file ref |

## Security considerations

- Authentication: basic auth password unchanged; only the path prefix changes.
- Authorization/guards: built-in read/grep/edit/write/lsp stay denied; the
  V2 plugin must preserve the workspace bridge path checks.
- Secrets: `{file:./provider.key}` only; no V2 log injection.
- Network: unchanged egress/sandbox policy.

## Rollout

Legacy is the default; the agent image sets V2. Rollback is the image pin plus
`HARNESS_OPENCODE_API=legacy`. No DB or API rollout.
