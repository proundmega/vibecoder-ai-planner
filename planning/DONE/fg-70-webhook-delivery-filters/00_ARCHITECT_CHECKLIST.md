---
id: "fg-70"
title: "Webhook Delivery Filters"
status: done
priority: "P2"
effort: "Medium"
scope: "Both"
created: "2026-12-02"
updated: "2026-12-02"
pr: "355, 357"
branch: "feat/fg-70a-delivery-filters"
depends_on: ["fg-63", "fg-65"]
---

# 00 — Webhook Delivery Filters (fg-70)

> **Owns:** status, status evidence, ticket map, readiness/completion gates,
> deferred scope, user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix
> (`03`), exact file operations (`04`).

## Why this ticket exists

`fg-65` shipped the owner-only delivery audit and the settings viewer, but the
list can only be read newest-first. An owner debugging a specific review or
merge event still scans every page to find the `ignored` rows, one event type
or one ticket. `fg-63` D2 and `fg-65` D2 recorded filtering as a follow-up.
This ticket adds optional `outcome`/`event`/`ticketId` filters to the existing
endpoint and exposes them in the card, and makes a failed initial read
retryable (a `fg-65` #351 review note). A live tail stays deferred (`D1`).

## Ticket map

| Doc | Present | Note |
|---|---|---|
| `01_ARCHITECT_REQUIREMENT.md` | ☑ | FR1–FR4, NFR1–NFR4 |
| `02_ARCHITECT_DESIGN.md` | ☑ | query contract, validation, failure modes, security |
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
- [x] Open decisions are answered (filters are additive; the live tail is deferred)
- [x] No fact is duplicated across documents
- [x] Code lanes are split under 8 files / 400 lines each (`03` → Lane accounting)
- [x] Review policy applies: independent reviewer, evidence-backed findings, blocking-only fix rounds
- [x] Status evidence below matches the intended status (plan merges with slice A)

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #355 (with slice A) | ☑ |
| Implementation merged | `e1fe7ab6` (#355) and `524017ce` (#357, with #356 folded into the stack) | ☑ |
| Verification results | `03` → Results (backend 197/2727; integration 20; frontend 72/673; contract 42) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Live tail of new deliveries (poll/SSE); filters land first | fg-65 D2 | UX | fg-71 | in review (fg-71 #362) |
| D2 | `(repo_id, outcome, id DESC)`-style indexes only if filtered volume makes the sort visible | fg-65 D3 | Performance | follow-up | open |
| D3 | Saved filter presets or deep links that carry the filters in the URL | self | UX | follow-up | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Filter interaction | apply on change / explicit Apply button | Apply on change; the list is small and bounded | apply on change |

## Completion gate

- [x] `01` requirements all mapped and passing
- [x] `03` Results has a dated row with the merge commit
- [x] Deferred register reviewed; open items have owners
- [x] Status is `done` in frontmatter and the index rows agree

## Notes

Live tail is explicitly out of scope here so the filter contract can land under
the lane budget; it is tracked in `D1`.

The extra Jenkins branch job for #355 stayed pending for 40+ minutes and is not
part of the active master ruleset; `jenkins/pr-head` was the required check and
gated the merge.
