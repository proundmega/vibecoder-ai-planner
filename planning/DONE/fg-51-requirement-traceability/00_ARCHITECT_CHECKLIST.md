---
id: "fg-51"
title: "Requirement Traceability and Merge Readiness"
status: done
priority: "P1"
effort: "Large"
scope: "Both"
created: "2026-11-08"
updated: "2026-12-11"
pr: 507
branch: feat/fg-51-trace-integration
depends_on: ["fg-31", "fg-32", "fg-36", "fg-45", "fg-48"]
---

# 00 — Requirement Traceability and Merge Readiness (fg-51)

> **Owns:** status, status evidence, ticket map, readiness/completion gates,
> deferred scope, user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix (`03`),
> exact file operations (`04`).

## Why this ticket exists

Every planning suite numbers its requirements (`FR1`, `NFR1`, …) and `03` maps
them to planned tests, but nothing proves after implementation that each
requirement is actually implemented and verified. `fg-48` checks the planning
documents for internal consistency; it cannot see the code, the test run or the
verification result. A reviewer sees a diff and maybe a green test suite, not a
requirement-to-evidence map. The result is that a partially implemented or
untested requirement can reach `human_approval` and merge.

## Ticket map

| Doc | Present | Note |
|---|---|---|
| `01_ARCHITECT_REQUIREMENT.md` | ☑ | |
| `02_ARCHITECT_DESIGN.md` | ☑ | |
| `03_ARCHITECT_IMPLEMENTATION.md` | ☑ | |
| `04_SPECIFICATION.md` | ☐ | optional |
| `05_RUNBOOK.md` | ☐ | |

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*` requirements with testable acceptance
- [x] `01` has assumptions and change impact; `02` has failure modes and security considerations (see `fg-45`)
- [x] `02` records the current-state audit, evidence sources and gate design
- [x] `03` has a verification-matrix row for every requirement
- [x] `fg-31`, `fg-32`, `fg-36`, `fg-45` and `fg-48` own their adjacent pieces; this ticket does not duplicate them
- [x] The feature is additive and can ship behind `TRACEABILITY_GATE_MODE=warn`

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | `03` Results, slices 1–3 | ☑ |
| Implementation completed | PR #507 (`4c8feced`); merge-side gate PR #511 (`4c8b9f61`) | ☑ |
| Verification results | 212 backend suites / 3056 tests; 75 frontend files / 734 tests; real-PG gate-lock and fix-queue tests | ☑ |

Implementation merged in #490 (core), #502 (gate + waivers) and #507 (review,
fix and panel); `03` carries the dated Results rows.

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Semantic code-to-requirement inference without annotations; superseded by fg-158 reviewer convergence findings while traceability stays annotation-based | self | Tooling | fg-158 | dropped |
| D2 | Auto-generate missing tests from acceptance criteria | self | Agent / Testing | none | open |
| D3 | Report adapters beyond JUnit XML, Jest/Vitest JSON and pytest JSON | self | Tooling | none | open |
| D4 | Cross-ticket / cross-repository traceability | self | Tooling | none | open |
| D5 | Traceability trends and dashboards | fg-41 | Observability | DONE/fg-41-harness-observability | open |
| D6 | Monorepo / package-scoped requirement mapping | self | Tooling | none | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | How authors declare the requirement → code/test mapping | annotations only / manifest only / both | Both: annotations preferred; a manifest covers generated and legacy code | Both |
| 2 | Initial gate mode | `warn` first / `enforce` immediately | `warn` for one pilot suite, then `enforce` | `warn` default; `enforce` opt-in |
| 3 | Where the gate runs | PR head only / merge queue only / both | PR head first; `fg-36` reuses the latest snapshot | PR head gate; the merge re-reads the trace snapshot at the approved head and rejects a stale one (gaps follow the mode) |
| 4 | Authoritative test evidence | CI reports / supervisor verification / both | Both; the supervisor result for the reviewed SHA is authoritative | Both; verification must match the evidence SHA |

## Completion gate

- [x] Every requirement is met
- [x] `03` Results has a dated, non-placeholder row
- [x] `status` is `done` only after the implementation PR merged, and `pr` is set
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file
- [x] `fg-32` fix requests and the `fg-36` merge gate consume the trace API and reject a stale SHA
- [x] The trace event carries `run_id`, and the query path is covered by a test

## Notes

This is the implementation-side counterpart to `fg-48`. Keep the report
factual: counts and per-requirement rows, not a composite “readiness score”.
A single percentage hides which requirements are missing and invites gaming.
