---
id: "fg-129"
title: "Merge Queue Cooldown Lifecycle Hardening"
status: in_review
priority: "P3"
effort: "Small"
scope: "Frontend"
template: light
risk: "low"
created: "2026-12-10"
updated: "2026-12-10"
pr: 499
branch: "feat/fg-129-cooldown-hardening"
depends_on: ["fg-128"]
---

# 00 — Merge Queue Cooldown Lifecycle Hardening (fg-129)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

fg-128 added the force cooldown countdown, and the reviewer opened fg-128 D4:
`onUnmounted` only clears a timer that has already started, so a 429 that lands
after the panel unmounts still schedules a ticker on a dead component; and the
countdown test waits a real ~1.1s with no restart case. This slice closes that
gap: guard the post-unmount 429 and make the lifecycle tests deterministic.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A force 429 that settles after the panel unmounted must not start a countdown, schedule a timer or write cooldown state. | A component test rejects the deferred force call after `unmount()` and asserts `vi.getTimerCount() === 0` and no state change error. |
| FR2 | The cooldown lifecycle is covered with deterministic fake timers: the tick text, the re-enable at expiry with no pending timer, and a restart from a second 429 that leaves exactly one timer. | Component tests advance fake time instead of sleeping; `vi.getTimerCount()` is asserted at each stage. |
| NFR1 | Frontend-only; mounted-panel behavior is unchanged and no API/backend/generated-client change. | No backend diff; typecheck, lint and the frontend suite pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | `flushPromises` from `@vue/test-utils` uses `setTimeout`, so fake timers need a microtask/`$nextTick` settle helper instead. | Tests hang or miss the render. | The helper is only `$nextTick`, and every asynchronous assertion passes under fake timers. |
| A2 | Vue's scheduler uses microtasks, so `$nextTick` still flushes renders while `setTimeout` is faked. | The confirm button never renders. | The restart/expiry tests click through the two-step control under fake timers. |
| A3 | A disposed panel needs no state cleanup beyond skipping the cooldown; the instance is being discarded. | Wasted guard or a leak. | The unmount test asserts a zero timer count after the late 429. |

## Change impact

Adds a `disposed` flag set in `onUnmounted` and short-circuits `startCooldown`
(and the 429 branch) after unmount in `MergeQueuePanel.vue`; rewrites the
fg-128 cooldown tests to fake timers and adds the unmount and restart cases.
No API, backend, routing or generated-client change.

Failure modes and security:

- The guard prevents a timer and a ref write on an unmounted component; it does
  not change the backend limiter, which remains the enforcement boundary.
- Restart still clears the previous timer first, so repeated 429s cannot leave
  two tickers running.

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
| Plan + implementation | PR #499; feature `4aba5872` | ☑ |
| Verification results | `03` → Results (frontend 725/74; targeted 19; backend 2987; typecheck; lint 0 errors); Jenkins PR-499 #1/#2 (`44667378`) SUCCESS; later heads are docs-only | ☑ |
| Merge | PR #499; the closeout PR adds the merge commit | ☐ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Treat the whole force handler as cancelled after unmount, not just the cooldown | self | Robustness | follow-up; the other post-unmount writes are harmless ref writes today | open |

## Decisions needed from the user

*None; this is a defensive lifecycle guard on an advisory UI timer.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
