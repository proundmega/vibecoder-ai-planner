---
id: "fg-130"
title: "Merge Queue Cooldown Test Timer Hygiene"
status: done
priority: "P3"
effort: "Small"
scope: "Frontend"
template: light
risk: "low"
created: "2026-12-10"
updated: "2026-12-10"
pr: 501
branch: "feat/fg-130-timer-hygiene"
depends_on: ["fg-129"]
---

# 00 — Merge Queue Cooldown Test Timer Hygiene (fg-130)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

fg-129 made the cooldown lifecycle tests deterministic but only restored real
timers inside the unmount case's `finally`. The first two fake-timer tests
therefore leave fake timers installed; a reorder, an early failure or a new case
placed after them can inherit a faked clock and `setTimeout`. The reviewer
recorded this as fg-129 D2. This slice restores real timers after every test
and removes the now-redundant local `finally`.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Every test restores real timers in `afterEach`, so no case can leak a fake clock or fake `setTimeout` into the next one. | The file adds a module-level `afterEach(() => vi.useRealTimers())`, the unmount case drops its `finally`, and the suite passes under `--sequence.shuffle`. |
| NFR1 | Test-only change; no production code, API, backend or generated-client change. | No source diff outside the test file; typecheck, lint and the frontend suite pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Vitest's default `sequence.hooks` ("stack") runs the later-registered `afterEach` first, so timers are restored before the auto-unmount. | Unmount runs under fake timers, which is still safe but less clear. | The shuffled run passes with the auto-unmount in place. |
| A2 | No test depends on fake timers surviving past its own body. | A test breaks once restoration moves to `afterEach`. | All 20 cases pass in the default order and shuffled. |

## Change impact

Adds one module-level `afterEach` hook and removes the local `try/finally`
restore in `mergeQueuePanel.test.ts`. No production behavior change.

Failure modes and security:

- Restoring timers after every case removes cross-test contamination; the
  unmount guard itself is unchanged.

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
| Plan + implementation | PR #501; feature `d69f9248`; merge head `6ed4eee2` | ☑ |
| Verification results | `03` → Results (frontend 726/74; targeted 20 default + shuffled; backend 3025; typecheck; lint 0 errors); Jenkins PR-501 #3 (`65cf765c`) SUCCESS; merged as `6ed4eee2` | ☑ |
| Merge | #501 merged `6ed4eee2`; fg-129 D2 closed; fg-130 D1 remains deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Add a lint rule or setup hook that restores real timers globally | self | Testing | follow-up; a repo-wide `afterEach` could hide a case that needs fake timers past its body | open |

## Decisions needed from the user

*None; test-only hygiene.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
