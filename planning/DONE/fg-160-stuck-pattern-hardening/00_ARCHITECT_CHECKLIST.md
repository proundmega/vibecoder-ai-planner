---
id: "fg-160"
title: "Deterministic Stuck-Pattern Hardening"
status: done
priority: "P2"
effort: "Small"
scope: "Agent"
template: light
risk: "medium"
created: "2026-12-29"
updated: "2026-12-30"
pr: 640
branch: "feat/fg-160-stuck-pattern-hardening"
depends_on: ["fg-38", "fg-55"]
---

# 00 — Deterministic Stuck-Pattern Hardening (fg-160)

> **Light suite.** Owns status, requirements, assumptions, change impact, gates,
> deferred scope and decisions. Design lives in `03` only when a step needs it.

## Why this ticket exists

`DoomLoopDetector` only counts consecutive identical tool signatures. It misses
other deterministic stuck patterns: the same action failing repeatedly, two
actions alternating in a ping-pong, assistant monologue streaks without tool
progress, and repeated context-window failures. Adding these costs zero model
tokens and catches waste before the time/tool budget is exhausted.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Extend the supervisor stuck detector with bounded sliding-window patterns while preserving existing repeated-signature detection and call-ID dedupe: (a) same action→error cycle repeated N times (default 3), (b) two signatures alternating N cycles (default 6), (c) N consecutive assistant messages without tool progress (default 3), (d) repeated context-window errors. Thresholds are configurable with validated bounds (`0` disables a pattern); normal varied progress sequences do not trip. | Detector unit tests cover each pattern, threshold boundaries, disabled thresholds, lifecycle duplicate events, canonical-arg equality, semantic error/content comparison and false-positive sequences. |
| FR2 | Route any stuck pattern through the existing escalation flow with bounded diagnostics (pattern name, tool names, signature prefixes only — never raw args/secrets): create a fresh detector for every run regardless of whether the question loop is enabled (today it is null when disabled), with the enabled path asking a human and resetting all pattern windows on continue while respecting the continue cap; the disabled path aborts immediately through the existing failure path before publish with no question call. Emit the existing `doom_loop.escalated`/`doom_loop` question contract with an added pattern reason for compatibility and audit-safe metadata. | Processor/config tests cover detector creation with loop on/off, enabled escalate/continue-cap/abort, disabled immediate abort/no question/no publish, reset on continue, event payload redaction and env parsing/bounds. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | OpenCode harness events expose tool call/error state, text messages and call IDs needed for windowed comparisons. | Detector needs another event source or lighter patterns. | `HarnessEvent`, `OpenCodeUsage.toolCall`, `OpenCodeClient` event mapping and existing doom-loop tests. |
| A2 | Existing fg-55 escalation/question and budget paths can carry a reason/pattern payload without backend schema changes. | A backend event/contract change would expand scope. | `HarnessTicketProcessor` doom-loop handler and `HarnessEventService` known event types. |
| A3 | Defaults chosen from fg-55/OpenHands patterns are low-false-positive; thresholds can be tuned per deployment via env. | Over-eager aborts on legitimate repeated commands. | Unit sequences and existing harness tests; env overrides validated. |

## Change impact

Single-layer agent change: `DoomLoopDetector`, `HarnessConfig` env thresholds and `HarnessTicketProcessor` wiring/event diagnostics plus agent tests; no backend, database, API, frontend or prompt changes. No added model calls/tokens; disabled paths preserve current behavior.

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
| Plan merged | PR #637 merged as `2f66e880` | ☑ |
| Implementation merged | PR #640 (`4907f8fd`; merged `5cde5c16`) | ☑ |
| Verification results | `bash scripts/verify-local.sh` passed (agent 1653 tests, 10 skipped; backend/frontend/lint/typecheck/build/planning checks); targeted `DoomLoopDetectorTest`, `HarnessConfigTest`, `HarnessTicketProcessorTest` passed | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | LLM-based semantic stuck/quality critique beyond deterministic windows | self | Autonomy | follow-up | open |
| D2 | Per-model/per-repo stuck threshold tuning and UI timeline markers; absorbs the former fg-46 per-project stuck threshold note | self | Observability | follow-up | open |

## Decisions needed from the user

*None. New patterns use bounded defaults and are tunable/disablable via env; existing escalation behavior is preserved.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
