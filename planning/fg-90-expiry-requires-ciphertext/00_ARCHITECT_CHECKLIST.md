---
id: "fg-90"
title: "Expiry Requires Previous Ciphertext"
status: in_review
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-03"
updated: "2026-12-03"
pr: 401
branch: "feat/fg-90-expiry-ciphertext"
depends_on: ["fg-89"]
---

# 00 — Expiry Requires Previous Ciphertext (fg-90)

> Light suite: one backend guard and its unit tests; no API shape, DB migration,
> auth, permission or agent-boundary change.

## Why this ticket exists

`fg-89` exposes the previous-secret expiry, but the read/rotate helper checks
only the timestamp and grace setting. The receiver also requires the stored
previous ciphertext before accepting the old secret. Current writes set and
clear both together, so inconsistent rows are not reachable today; this guard
keeps the UI honest if a row is ever inconsistent.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The read returns `previousSecretExpiresAt` only when grace is enabled, the expiry is in the future and `webhook_previous_secret_encrypted` is present; otherwise `null`. | Future expiry with missing ciphertext → `null`; with ciphertext → timestamp. |
| FR2 | The rotate response applies the same guard to the `RETURNING` row. | A mock row with an expiry but no previous ciphertext returns `null`. |
| NFR1 | The ciphertext is never returned; consistent rows behave exactly as `fg-89` and existing response fields are unchanged. | Responses have no previous ciphertext/secret; existing read/rotate assertions pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Write paths set or clear the ciphertext and expiry together. | Inconsistent rows would appear in the UI. | `GitProjectService` rotate SQL; this guard covers the defensive case. |
| A2 | Selecting the ciphertext for the guard does not expose it. | A response leak would be security-relevant. | The helper uses it only for a presence check; only the timestamp reaches responses. |

## Change impact

`n/a` — backend-only defensive mapping; no API shape, DB schema, auth,
permission, migration, job or deployment change.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | This PR (plan and implementation together) | ☐ |
| Implementation completed | `5576ee4e`, review tests `05c89025` (#401, pending merge) | ☑ |
| Verification results | `03` → Results (backend 199/2829; real-PG rotation 5/5; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Validate that the stored previous ciphertext decrypts before advertising the expiry | fg-90 review | Reliability | follow-up | open |

## Decisions needed from the user

*None.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
