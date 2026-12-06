# 01 — Requirement (fg-112)

> **Owns:** problem, goals, requirements, assumptions and change impact.
> **Not here:** design (`02`), verification (`03`), status/deferrals (`00`).

## Problem

The agent harness is coupled to OpenCode 1.19.5: it posts `/session`,
`/session/:id/message`, reads `/event` with `message.part.updated` events and
installs guarded tools in `~/.config/opencode/tools`. OpenCode 2.4.5 exposes
`/api/*`, a `{text}` prompt, named `session.*` events and plugin-based tools.
Running the latest client currently fails (405 on `POST /session`).

## Goals

1. Add an opt-in V2 API mode that works with `opencode serve` 2.4.5.
2. Preserve the existing prompt-runner/transcript and supervisor behavior.
3. Keep the guarded-tool security model on V2.
4. Bump the agent image to 2.4.5 without breaking the legacy mode.

## Non-goals

- Mapping the V2 form/question flow to the fg-55 human loop (D1).
- Migrating the legacy 1.19.5 image users in this change.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | V2 basic auth, `GET /global/health` (status), `/api/event` SSE and `/api/session` are stable. | The mode would need another path or auth scheme. | Live V2 session created `hello.txt` and emitted `session.execution.succeeded`. |
| A2 | `session.text.ended` carries the full assistant text, so the transcript can normalize one text event per message. | Deltas would need accumulation. | The live event carried the full `data.text`. |
| A3 | V2 loads plugins from `~/.config/opencode/plugin` (or the `plugins` config) and the guarded tool sources can be hosted there. | The plugin API would need a rewrite. | To be verified in FR3. |
| A4 | `HARNESS_OPENCODE_API=v2` is sufficient to select the mode. | Version detection is needed (D2). | The image/entrypoint sets it. |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | In V2 mode the client creates a session with `POST /api/session` (`{title}` → `data.id`), sends `POST /api/session/:id/prompt` (`{text}`), deletes `DELETE /api/session/:id` (204), subscribes to `/api/event` and uses `/api/session/:id/diff`. | Client tests assert each path/payload against a V2 fake server; legacy tests still pass. |
| FR2 | V2 events are normalized for the existing runner: `session.text.ended` → text part, `session.execution.succeeded`/`session.idle` → idle, `session.execution.failed`/`interrupted` → error, `session.tool.*` → tool, `permission.asked` → permission question. | A V2 prompt-runner test returns the assistant text, sees the terminal event and reports errors; transcript behavior is unchanged. |
| FR3 | The guarded `sandbox_read`/`sandbox_grep`/`sandbox_write`/`sandbox_edit`/`sandbox_bash` tools load in V2 and the built-in read/grep/edit/write/lsp stay denied. | A V2 config/plugin test asserts the plugin location and denials; the live E2E uses the guarded tool. |
| FR4 | The agent image pins OpenCode 2.4.5 and sets `HARNESS_OPENCODE_API=v2`; the legacy mode remains the default outside that image. | Dockerfile grep/contract test; legacy agent tests pass unchanged. |
| NFR1 | No secret material enters logs/config; no backend/API/DB/frontend change; a failed V2 call fails closed. | Existing redaction tests; no new route/DB diff; error tests assert IOException. |

## Change impact

`OpenCodeClient`, its V2 fake/test, `OpenCodeConfigWriter`/plugin installation,
the agent `Dockerfile`, and the suite docs. No backend route, DB schema,
frontend, permission or API contract change.

## Dependencies

- Depends on: `fg-113` (OpenCode Go Responses API), which the V2 live E2E needs.
- Blocks: none.
