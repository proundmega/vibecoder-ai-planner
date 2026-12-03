---
id: "fg-65"
title: "Webhook Delivery Audit API"
status: done
priority: "P2"
effort: "Medium"
scope: "Both"
created: "2026-12-02"
updated: "2026-12-02"
pr: "337, 345"
branch: "feat/fg-65-webhook-delivery-api"
depends_on: ["fg-63"]
---

# 00 — Webhook Delivery Audit API (fg-65)

> **Owns:** status, status evidence, ticket map, readiness/completion gates,
> deferred scope, user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix
> (`03`), exact file operations (`04`).

## Why this ticket exists

`fg-63` records every accepted webhook delivery in `git_webhook_deliveries`
(outcome, event, ticket, review number, error code), but the rows are only
visible in SQL. An owner whose review or merge event did nothing cannot tell
whether the signature failed, the event was `ignored` (`fix_loop_off`,
`review_base_moved`, `ticket_not_in_review`, `stale_event`) or the ticket
lookup missed. `fg-63` D2 tracks the delivery audit viewer; this ticket adds
the owner-only listing API and, in a later slice, the UI that consumes it.

## Ticket map

| Doc | Present | Note |
|---|---|---|
| `01_ARCHITECT_REQUIREMENT.md` | ☑ | FR1–FR4, NFR1–NFR3 |
| `02_ARCHITECT_DESIGN.md` | ☑ | endpoint contract, query, failure modes, security |
| `03_ARCHITECT_IMPLEMENTATION.md` | ☑ | slices, lane accounting, matrix, results |
| `04_SPECIFICATION.md` | ☐ | not needed |
| `05_RUNBOOK.md` | ☐ | not needed |

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement
- [x] `01` has assumptions and change impact; `02` has failure modes and security considerations
- [x] `02` records the current-state audit and the chosen design
- [x] `03` has a verification-matrix row for every `FR*`/`NFR*`
- [x] Tests are named with their requirement ID
- [x] Deferred register below is complete; out-of-scope items are recorded here
- [x] Open decisions are answered (retention stays with `fg-63` D8)
- [x] No fact is duplicated across documents
- [x] `fg-63` D2 now points at this suite for the viewer
- [x] Code lanes are split under 8 files / 400 lines each (`03` → Lane accounting)
- [x] Review policy applies: independent reviewer, evidence-backed findings, blocking-only fix rounds
- [x] Status evidence below matches the final status

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #337 (plan merged with slices A+B) | ☑ |
| Implementation merged | `60707a2b` (#337, A+B) and `386bae87` (#345, slices C1–C3, with #347/#348 merged into the stack) | ☑ |
| Verification results | `03` → Results (A+B 196/2702 unit, integration 31/276; slice C frontend 72/665, contract 42) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Retention/pruning and delivery metrics; the table still grows unbounded | fg-63 D8 | Observability | fg-66 | done (fg-66 #339) |
| D2 | Filter by outcome/event/ticket and a live tail of new deliveries | self | UX | fg-70 | filters done (fg-70 #355/#357); live tail open as fg-70 D1 |
| D3 | A `(repo_id, id DESC)` index only if real volume makes the sort visible | self | Performance | follow-up | open |
| D4 | UI slice (FR4): card list, load-more cursor, hand-written client and the contract row; it also depends on `fg-64` (#334) for the card | self | UX | this suite | done (#345; nits in #351) |
| D5 | The 200 response schema and typed client are in place (C1); C2 adds the hand-written client, validator and contract row; C3 renders the card list. | self | Developer experience | slice C | done (#345) |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Retention default | keep everything until D8 / add a default window now | Keep D8 separate so the audit history is not silently truncated | keep until D8 |
