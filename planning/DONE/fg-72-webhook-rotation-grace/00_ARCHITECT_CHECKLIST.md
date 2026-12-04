---
id: "fg-72"
title: "Webhook Secret Rotation Grace Window"
status: done
priority: "P2"
effort: "Medium"
scope: "Backend"
created: "2026-12-03"
updated: "2026-12-03"
pr: 363
branch: "feat/fg-71-webhook-rotation-grace"
depends_on: ["fg-63"]
---

# 00 — Webhook Secret Rotation Grace Window (fg-72)

> **Owns:** status, status evidence, ticket map, readiness/completion gates,
> deferred scope, user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix
> (`03`), exact file operations (`04`).

## Why this ticket exists

`fg-63` added per-repository webhook secrets and owner rotation. Rotation
replaces the secret immediately: a delivery already signed by the provider with
the old secret fails until the provider is updated. That creates a short but
real delivery gap during a normal security rotation. `fg-63` D5 records the
grace-window follow-up; this ticket keeps the previous secret server-side for a
bounded window and accepts it only when the new secret does not verify.

## Ticket map

| Doc | Present | Note |
|---|---|---|
| `01_ARCHITECT_REQUIREMENT.md` | ☑ | FR1–FR4, NFR1–NFR4 |
| `02_ARCHITECT_DESIGN.md` | ☑ | columns, rotation SQL, verification fallback, failure/security |
| `03_ARCHITECT_IMPLEMENTATION.md` | ☑ | work order, matrix, results |
| `04_SPECIFICATION.md` | ☐ | not needed |
| `05_RUNBOOK.md` | ☐ | not needed |

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement
- [x] `01` has assumptions and change impact; `02` has failure modes and security considerations
- [x] `02` records the current-state audit and the chosen design
- [x] `03` has a verification-matrix row for every `FR*`/`NFR*`
- [x] Tests are named with their requirement ID
- [x] Deferred register below is complete; out-of-scope items are recorded here
- [x] Open decisions are answered or explicitly accepted as assumptions
- [x] No fact is duplicated across documents
- [x] Dependent suites are reconciled (`fg-63` D5 points here)
- [x] Review policy applies: independent reviewer, evidence-backed findings, blocking-only fix rounds
- [x] Status evidence below matches the intended status

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #363, merged `2bb85e71` | ☑ |
| Implementation merged | `641a5a61` (review fix), merged `2bb85e71` | ☑ |
| Verification results | `03` → Results (backend 198/2744 unit; integration 33 suites/287 tests, 1 skipped; lint 0 errors; Jenkins PR-363 #10 SUCCESS) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Multiple previous-secret generations; the first slice keeps only one | self | Security | follow-up | open |
| D2 | Per-project grace windows; the first slice uses one deployment setting | self | Operations | follow-up | open |
| D3 | Surface the previous-secret expiry in the settings card/API | self | UX | fg-89 | done (fg-89 #399, `21a031fe`) |
| D4 | A cleanup job that clears expired previous secrets; the first slice ignores and overwrites them | self | Operations | fg-78 | done (fg-78 #375) |
| D5 | Persist/audit rotation events separately from the delivery audit | self | Observability | follow-up | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Default grace window | 1h / 24h / 7d / no grace | 24h: enough for provider propagation and a rollback, still bounded | 24h (accepted) |
| 2 | Secret generations | one previous / many | One previous; a second rotation replaces it | one (accepted) |
| 3 | API visibility | hide / expose expiry | Hide in the first slice; the grace is server-side and D3 tracks UI/API visibility | hidden (accepted) |

## Suite ID note

This work started as `fg-71`; #362 claimed `fg-71` for the delivery live-tail
suite, so this suite is `fg-72`. The branch name retains the historical
`feat/fg-71-webhook-rotation-grace` prefix.

## Relationship to other suites

- `fg-63` D5 (rotation grace window) is implemented here; the done suite's D5
  row points at this suite.
- `fg-63` A2 added the rotate/read endpoints and `fg-64` slice B (#342) added the one-time
  reveal; this suite changes only the server-side verification/rotation
  internals, not the response shape.
- `fg-64`/`fg-65`/`fg-70` settings/delivery UI work is independent; the grace
  is invisible there in the first slice.
