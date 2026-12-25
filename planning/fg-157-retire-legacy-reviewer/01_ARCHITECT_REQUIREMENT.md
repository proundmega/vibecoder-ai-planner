# 01 — Requirements (fg-157)

> **Owns:** problem, goals, requirements, assumptions and change impact.
> **Not here:** design (`02`), verification (`03`), status/deferrals (`00`).

## Problem

`AgentApp` still carries two reviewers. `ReviewMode` selects the legacy
`ReviewProcessor` by default, while `REVIEW_HARNESS_MODE=opencode` selects the
OpenCode `ReviewWorker`; `REVIEW_LEGACY_SHADOW` can run both. The legacy path
uses direct provider clients, can transition an approved ticket straight to
`done`, and is incompatible with OpenCode-provider requirements. It is a
rollout artifact from fg-31/fg-138, not a supported parallel architecture.

## Goals and non-goals

**Goals:** make the OpenCode harness reviewer the only review cycle for
reviewer runtimes; remove `REVIEW_HARNESS_MODE`, `REVIEW_LEGACY_SHADOW`,
`ReviewMode`, `ReviewProcessor` and unused direct provider clients; prove parity
across every supported provider mapping before deleting the fallback.

**Non-goals:** changing review prompts, findings, attestation or merge/autonomy
policy; removing `HARNESS_OPENCODE_API` or other deferred legacy aliases; changing
spec-review/estimator passes or CI context behavior.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | `OpenCodeConfigWriter`/`ReviewWorker` support every provider type the legacy path accepted (`claude`/`anthropic`, `openai`, `opencode`, `opencode-go`, generic custom base URL). | An adapter or explicit unsupported-provider boundary is required before removal. | FR3 parity tests over provider mappings, base URLs and permissions. |
| A2 | Reviewer runtimes always have a harness-capable `HarnessTicketProcessor` and existing project/role grants. | Reviewer construction needs a fallback or clear disabled state. | Agent selection tests and unchanged role/grant enforcement. |
| A3 | Harness approval semantics are the intended product behavior: comment/review attestation then `human_approval`, never direct `done`. | Workflow or operator docs must change before deletion. | ReviewWorker tests and ticket transition assertions. |
| A4 | Old env files may retain the removed variables; ignoring them must not break startup. | An explicit deprecation error would be required. | Startup/config tests with both variables set. |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Remove `REVIEW_HARNESS_MODE` and `REVIEW_LEGACY_SHADOW` from agent config/Compose/env templates/live docs so the agent no longer reads or branches on them. | Repo checks find no live references; Compose renders without both entries; an agent started with stale values behaves identically. |
| FR2 | Make `ReviewWorker` the sole reviewer path for reviewer runtimes and delete the legacy stack (`ReviewMode`, `ReviewProcessor`, shadow call, unused direct provider clients/adapters). | Reviewer cycle runs only `ReviewWorker` (plus `SpecReviewWorker`); code/tests no longer reference removed classes/flags; approved review cannot write `done`. |
| FR3 | Prove provider parity before deletion: focused tests cover all provider mappings, custom base URLs, read-only review permissions, CI context and existing verification/redaction behavior. | New/updated agent tests pass for `claude`/`anthropic`, `openai`, `opencode`, `opencode-go` and generic providers; harness config preserves base URL/API key handling without leaking secrets. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Preserve security boundaries: runtime role/project grants, read-only review workspace, no publish/merge capability from reviewer, and redacted logs/warnings. | Existing auth/role, permission and redaction tests pass; new removal tests assert no provider secret in config/logs. |
| NFR2 | Remove dead code without API, DB, frontend or attestation contract changes; provide full verification and clean rollback. | Full agent/backend suites, lint/typecheck/build and planning checks pass; diff is revertible with no migration. |

## In scope

- Agent reviewer selection/construction, legacy reviewer classes/providers and
  related tests.
- Agent Compose/env/docs and live operator docs/runbooks mentioning the flags.
- Regression tests and verification evidence for the parity and removal.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | None. | No route/server contract change. |
| Database/migrations | None. | No schema or data change. |
| Frontend | None. | No UI change. |
| Agent/harness | Single reviewer path; legacy direct-API review and shadow mode removed. | `AgentApp`, `ReviewWorker`, `OpenCodeConfigWriter`, tests |
| Permissions/auth | No change; existing runtime grants and review attestation remain authoritative. | Role/attestation tests |
| Background jobs/external calls | One reviewer poll path; removes direct provider calls and duplicate/shadow review calls. | Agent cycle tests |
| Downstream tickets | Closes `fg-142` D1, `fg-138` D3, `fg-31` D4 and `fg-113` D3; reviewer role no longer depends on a legacy fallback. | Suite indexes/notes |
| Rollback | Revert the implementation commit/PR; no migration or persisted state. | No data migration |

## Out of scope

- `HARNESS_OPENCODE_API` version detection/removal (`00` D1).
- Live credentialed third-party provider matrix (`00` D2).
- Other compatibility env aliases (`00` D3).
- Changing review prompts, findings, second-pass policy or merge/autonomy gates.

## Dependencies

- Depends on: `fg-31`, `fg-112`, `fg-113`, `fg-138`, `fg-142`.
- Blocks: none; closes deferred item shared by those suites.
