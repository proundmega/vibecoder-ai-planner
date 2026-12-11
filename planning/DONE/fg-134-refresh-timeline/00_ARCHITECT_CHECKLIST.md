---
id: "fg-134"
title: "Refresh Reloads the Forced Timeline"
status: done
priority: "P3"
effort: "Small"
scope: "Frontend"
template: light
risk: "low"
created: "2026-12-10"
updated: "2026-12-10"
pr: 512
branch: "feat/fg-134-refresh-timeline"
depends_on: ["fg-133"]
---

# 00 — Refresh Reloads the Forced Timeline (fg-134)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

fg-133's FR3 says the timeline reloads on Refresh as well as after a force.
`refresh()` does call `loadForced()`, but the only timeline tests cover mounting
and the force path; the existing Refresh test (fg-125) asserts the queue read
only. The reviewer recorded this as fg-133 D4. This slice pins the Refresh path
with its own assertion.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Clicking Refresh reloads the timeline as well as the queue and the policy, and the rendered timeline reflects the new events. | A component test clicks Refresh, asserts a second `getHarnessProjectEvents` call and the updated rows. |
| NFR1 | Test-only change; no production code, API, backend or generated-client change. | No source diff outside the test file; typecheck, lint and the frontend suite pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The Refresh button is enabled outside a load, so the click reaches `refresh()`. | The test would not exercise the path. | The test asserts the queue read too, proving `refresh()` ran. |
| A2 | The timeline read is independent of the queue read's outcome. | A failed queue read could hide the reload. | Not exercised here; the fg-133 failure test already pins independence. |

## Change impact

Adds one component test to `mergeQueuePanel.test.ts`. No production change.

Failure modes and security:

- The assertion binds FR3's Refresh promise to executable evidence, so a future
  refactor that drops `loadForced()` from `refresh()` fails the suite.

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
| Plan + implementation | PR #512; feature `9932be0c`; merge head `bd31037d` | ☑ |
| Verification results | `03` → Results (frontend 742/75; targeted 30; backend 3053; typecheck; lint 0 errors); Jenkins PR-512 #3 (`c09412d8`) SUCCESS; merged as `bd31037d` | ☑ |
| Merge | #512 merged `bd31037d`; fg-133 D4 closed; fg-134 D1 remains deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Merge the Refresh and force timeline tests behind one table-driven case | self | Testing | follow-up; two cases now overlap in setup | open |

## Decisions needed from the user

*None; test-only.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
