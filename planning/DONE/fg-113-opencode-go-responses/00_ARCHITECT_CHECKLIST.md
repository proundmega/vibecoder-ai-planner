---
id: "fg-113"
title: "Use the OpenCode Responses API for OpenCode Go"
status: done
priority: "P2"
effort: "Small"
scope: "Agent"
template: light
risk: "medium"
created: "2026-12-06"
updated: "2026-12-06"
pr: 448
branch: "fix/fg-109-opencode-go-responses"
depends_on: []
---

# 00 — Use the OpenCode Responses API for OpenCode Go (fg-113)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

OpenCode 1.19.5 defaults `opencode-go` to the chat-completions adapter. That
adapter serializes tool results in a shape OpenCode Go rejects with
`input/N/output: must be string/array/anyOf`, so the first tool call fails the
run. The provider's native Responses endpoint accepts the same tool calls.
Selecting `@ai-sdk/openai` for `opencode-go`/`opencode` fixes the live harness.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `opencode-go` and `opencode` provider entries use `npm: "@ai-sdk/openai"` and the provider's default base URL (`https://opencode.ai/inference/go/openai/v1` and `.../inference/openai/v1`); a supplied base URL wins and the key stays a `{file:./provider.key}` reference. | Config test asserts npm, both defaults, the custom-base case and the key reference; the vibecode provider keeps `@ai-sdk/openai-compatible`. |
| FR2 | A real harness run under OpenCode Go completes a tool loop against the local repository and publishes the branch. | Live E2E: run `succeeded`, ticket `review`, branch pushed with the expected files and `npm test` passing. |
| NFR1 | No secret material enters the config; other providers are unchanged; no API, DB, frontend or permission change. | Existing config tests pass; the config text excludes the key. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | OpenCode 1.19.5 bundles `@ai-sdk/openai` and resolves `/responses` from the base URL. | The config would need a different package. | The live E2E used the package and posted `/responses`. |
| A2 | The provider's `/responses` endpoint accepts the chat tool-call sequence. | The chat adapter would remain required. | The same free model completed the tool loop and pushed. |
| A3 | The default base URLs are stable. | A deployment would need an explicit base URL. | The registry's `defaultBase` already uses the same values. |

## Change impact

`OpenCodeConfigWriter` and its test only. No backend route, DB, frontend,
permission or deployment change; the agent image already contains the package.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #448 (plan and implementation together), merged `be0d4030` | ☑ |
| Implementation completed | `2b983089` (final head; feature `16eb3c0f`, review/index docs on top) | ☑ |
| Verification results | `03` → Results (config 13/13; agent 1322 at PR, 1343 at merge tip; live E2E `9797420e`, head `33bc8a0`) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Migrate the harness client to the OpenCode V2 `/api/*` API and bump the agent image pin | fg-113 review | Agent | fg-112 (#452) | done (#452) |
| D2 | The supervisor periodic re-declare restarts children mid-run; the live E2E used a direct worker child | fg-113 E2E | Agent | follow-up | open |
| D3 | The reviewer role rejects `opencode-go` in the legacy review path; route reviews through the harness or a supported provider | fg-113 E2E | Agent | DONE/fg-157-retire-legacy-reviewer | done — legacy reviewer retired via fg-157 (#616, `a214872c`) |

## Decisions needed from the user

*None; the Responses API is the provider's native tool path.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
