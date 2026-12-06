---
id: "fg-103"
title: "Emit the Retention Cadence as Structured Log Fields"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-06"
updated: "2026-12-06"
pr: 429
branch: "feat/fg-103-structured-cadence-log"
depends_on: ["fg-75", "fg-99"]
---

# 00 — Emit the Retention Cadence as Structured Log Fields (fg-103)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-75` and `fg-99` put the effective cadence and alert threshold in the startup
message, which still forces a log pipeline to parse text. `fg-75` D1 asks for a
structured log field instead. This ticket keeps the human-readable message for
continuity and adds the effective values as the logger metadata argument.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The startup cadence `log.info` call passes `{ intervalSeconds, batch, maxBatches, retentionDays, threshold }` with the post-clamp values, alongside the existing message. | Tests assert the exact second argument for a non-default combination (`600/250/5/30`, threshold 7), the clamped case (`60/1000/1/90`, threshold 3) and the sub-second interval (`0.5`). |
| NFR1 | The message text and field order, the single `log.info` call, defaults and clamping are unchanged. | The `fg-75`/`fg-99` message expectations pass with only the metadata argument added. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Winston-style loggers accept a metadata object as the second argument. | The extra field would be dropped or misrendered. | `backend/src/utils/logger.js` uses winston; the unit tests assert the call shape. |
| A2 | Keeping the message avoids breaking operators or parsers keyed to it. | Dropping it would be a log-format break. | The existing message tests are kept unchanged apart from the added argument. |

## Change impact

`n/a` — one call site and its tests. No API, DB, frontend, agent-boundary,
permission or deployment-shape change.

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
| Plan merged | #429 (plan and implementation together), merged `7b9a8141` | ☑ |
| Implementation completed | `3363d8a3` (feature commit; final head `7dad45d5`) | ☑ |
| Verification results | `03` → Results (backend 200/2850; retention 35; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Publish the cadence as a gauge metric in addition to the log fields | self | Observability | follow-up | open |

## Decisions needed from the user

*None; keeping the message and adding metadata is backwards compatible. The structured fields satisfy `fg-99` D1's intent even though its wording says "instead of a message"; the text is retained so existing log readers keep working.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
