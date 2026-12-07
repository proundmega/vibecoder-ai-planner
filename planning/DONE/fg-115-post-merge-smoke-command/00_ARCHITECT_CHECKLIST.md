---
id: "fg-115"
title: "Post-Merge Smoke Command"
status: done
priority: "P3"
effort: "Medium"
scope: "Both"
template: light
risk: "medium"
created: "2026-12-06"
updated: "2026-12-06"
pr: 460
branch: "feat/fg-115-smoke-command"
depends_on: ["fg-36", "fg-114"]
---

# 00 — Post-Merge Smoke Command (fg-115)

> Light suite: the second half of fg-36 D13; planned after the deploy gate.

## Why this ticket exists

fg-36d1 verifies provider checks and fg-114 adds a deploy-preview poll, but a
project may need its own command smoke (for example `npm run smoke`) against the
merged commit. Running arbitrary project code needs the agent/sandbox path, so
this is a separate ticket from the backend-only deploy gate.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A project can opt in with a bounded `post_merge_smoke_command` and timeout; the value is untrusted input and is never run on the backend host. | Route/validator tests reject empty/oversized/control-character commands; the setting is exposed on `PUT /projects/:id`. |
| FR2 | After the merge and the fg-114 deploy gate (when enabled), the agent runs the command at the merge commit in an isolated workspace with a bounded timeout and sanitized environment; it never publishes. | Agent/processor tests assert the command, working directory, timeout, no publish and no credential env. |
| FR3 | A non-zero/timeout smoke result opens one incident and records `VERIFY_SMOKE_FAILED`/`VERIFY_SMOKE_TIMEOUT`; an unavailable sandbox fails closed. | Service/agent tests cover success, failure, timeout and sandbox-unavailable; only the transition winner notifies. |
| NFR1 | No merge/rollback/ticket transition change; the command cannot read credentials or write to the repository; existing verification behavior is unchanged when unset. | Existing suites pass; the agent uses the existing sandbox bridge and secretless environment. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The fix sandbox can be reused for a one-shot smoke run. | A new runtime/run type would be needed. | Design proposes a bounded reuse of the sandbox workspace. |
| A2 | A command string is acceptable after validation and shell wrapping. | An unsafe command could escape the sandbox. | The sandbox is the boundary; the backend never executes it. |
| A3 | Smoke runs after deploy verification when both are enabled. | Ordering could hide a failed deploy. | The merge-verification state machine runs deploy first. |

## Change impact

Backend project setting/verification state, agent run/processor and sandbox
execution, tests and docs. No merge, rollback, ticket transition or frontend
change in the first slice.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] Agent-boundary change is scoped to the existing sandbox; the backend never executes the command and the agent never publishes.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #451 merged as `74eb4545` | ☑ |
| Implementation completed | migration 078, smoke queue/verifier state, agent `MergeSmokeProcessor`; PR #460 implementation `73ab16e7`, review fixes `c0b705b3`, sandbox guard `60333290`, moved-base clone `4473de4f`; merge head `93cfe2f8` | ☑ |
| Verification results | `03` → Results (backend full 2950; targeted 162; agent full 1357/10 skipped; targeted 151; lint 0 errors); Jenkins PR-460 #6 (`53965308`) and #7 (`bdf140aa`) SUCCESS; merged as `93cfe2f8` | ☑ |
| Suite closed | #460, merged `93cfe2f8`; `fg-36` D13 smoke-command half closed; fg-115 D1-D3 remain deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Per-environment smoke commands and matrix support | fg-36 D13 | Agent | follow-up | open |
| D2 | Frontend editor for the smoke command | fg-36 D13 | UX | follow-up | open |
| D3 | Apply the active repo profile to the smoke sandbox (image/env/cache) | fg-115 | Agent | follow-up; the first slice uses the default sandbox | open |

## Decisions needed from the user

*None for the default-sandbox slice. Profile-aware execution is D3.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
