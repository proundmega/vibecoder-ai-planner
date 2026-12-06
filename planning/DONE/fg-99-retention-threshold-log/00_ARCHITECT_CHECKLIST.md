---
id: "fg-99"
title: "Include the Effective Alert Threshold in the Startup Cadence Log"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-05"
updated: "2026-12-05"
pr: 415
branch: "feat/fg-99-retention-threshold-log"
depends_on: ["fg-75", "fg-79"]
---

# 00 — Include the Effective Alert Threshold in the Startup Cadence Log (fg-99)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-75` logs the effective retention cadence at startup, but the alert threshold
added by `fg-76`/`fg-79` is not in that line. An operator reading the log cannot
tell which threshold is active, especially after the runtime `1–100` clamp.
`fg-79` D1 asks for the effective threshold in the startup cadence log.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The startup cadence line includes `threshold=<n>` with the alert threshold actually used after `clampInt` (default 3, explicit option respected, env-derived values clamped to `1–100`). | Tests assert `threshold=3` by default, `threshold=7` when `failureAlertThreshold: 7` is passed, and `threshold=100`/`threshold=1` for env values `500`/`0`. |
| NFR1 | The message prefix, the existing `interval`/`batch`/`maxBatches`/`retentionDays` fields and order, and the single `log.info` call are unchanged; no env, API or default change. | The three `fg-75` FR2 expectations pass with only the appended field. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The clamped threshold is already computed for the run and can be logged before scheduling. | The log could show a value different from the one enforced. | The test passes an explicit threshold and env clamps and reads the logged value. |
| A2 | Appending one field cannot break log consumers. | A parser keyed to the exact string would need the new field. | No code parses the line; the unit tests are the only consumers. |

## Change impact

`n/a` — one moved clamp and one appended field in `start()`, plus tests. No API,
DB, frontend, agent-boundary, permission or deployment-shape change.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed (or explicitly none) with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #415 (plan and implementation together), merged `88dff8b7` | ☑ |
| Implementation completed | `4a5f3ee4` (feature commit; final head `43c5555b`) | ☑ |
| Verification results | `03` → Results (backend 200/2836; retention 34; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Emit the cadence and threshold as structured log fields instead of a message | fg-75 D1 | Observability | fg-103 | in review (fg-103 #429) |

## Decisions needed from the user

*None; the existing message stays and gains one field.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
