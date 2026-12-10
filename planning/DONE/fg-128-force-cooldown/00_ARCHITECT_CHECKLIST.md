---
id: "fg-128"
title: "Merge Queue Force Cooldown Countdown"
status: done
priority: "P3"
effort: "Small"
scope: "Frontend"
template: light
risk: "low"
created: "2026-12-10"
updated: "2026-12-10"
pr: 495
branch: "feat/fg-128-force-cooldown"
depends_on: ["fg-121", "fg-125"]
---

# 00 — Merge Queue Force Cooldown Countdown (fg-128)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

The force route returns 429 with `Retry-After` when the per-user limit is hit
(fg-121/fg-122). The panel currently shows the static error message but leaves
Force now enabled, so an operator can immediately trigger another 429. fg-125
D2 (fg-121 D2) asks for a visible cooldown countdown.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A 429 from the force route starts a local countdown from the error's `retryAfter`, shows the remaining seconds, and disables the force controls; at zero the controls re-enable and the notice clears. Non-429 errors keep the existing error path. | Component tests assert the countdown text, the disabled control, the re-enable at expiry, and that a 403 still uses the error banner. |
| NFR1 | Frontend-only; no API, backend or generated-client change. The timer is cleared on unmount. | No backend diff; typecheck, lint and the frontend suite pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The API client attaches `rateLimitInfo.retryAfter` to a 429 (`client.ts`). | The countdown could not start. | The 429 test supplies the same shape the client throws. |
| A2 | The cooldown is panel-scoped; the global `RateLimitBanner` keeps its own countdown. | Two visible timers for the same limit. | The panel reads only the force error; the shared banner is unchanged. |
| A3 | The countdown restarts on a new 429 and never extends on refresh. | An early retry would 429 again. | Force controls are disabled while the countdown is active. |

## Change impact

Adds cooldown state, a 1s ticker and a warning line to `MergeQueuePanel.vue`.
No API, backend or routing change.

Failure modes and security:

- The countdown is advisory pacing; the backend limiter remains the enforcement
  boundary and still returns 429 if a request slips through.
- The timer is cleared on unmount and before a restart, so repeated 429s cannot
  leave multiple intervals. A 429 that arrives after unmount is tracked as D4.
- Non-429 failures (403/404/409/5xx) keep the existing error and no cooldown.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database schema, migration or API-contract change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan + implementation | PR #495; feature `142ffc0d`; merge head `40f42c45` | ☑ |
| Verification results | `03` → Results (frontend 723/74; targeted 17; backend 2987; typecheck; lint 0 errors); Jenkins PR-495 #3 (`4c4a458e`) SUCCESS; merged as `40f42c45` | ☑ |
| Merge | #495 merged `40f42c45`; fg-121 D2 and fg-125 D2 closed; fg-128 D1-D4 remain deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Share one countdown with the global rate-limit store/banner | self | UX | follow-up; the panel timer is local | open |
| D2 | Persist the cooldown across navigation | self | UX | follow-up; the store has localStorage | open |
| D3 | Show the absolute retry timestamp next to the countdown | self | UX | follow-up; `retryAt` is already returned | open |
| D4 | Guard a 429 that arrives after unmount and cover restart/cleanup with fake timers | reviewer | Testing | follow-up; `onUnmounted` only clears a timer that already started, and the countdown test uses a real 1.1s wait with no restart case | open |

## Decisions needed from the user

*None; the countdown is advisory and the backend limiter stays authoritative.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
