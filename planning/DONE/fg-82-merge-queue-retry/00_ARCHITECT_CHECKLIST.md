---
id: "fg-82"
title: "Bounded Retry and Backoff for the Merge Queue"
status: done
priority: "P1"
effort: "Small"
scope: "Backend"
template: full
risk: "medium"
created: "2026-12-03"
updated: "2026-12-03"
pr: 385
branch: "feat/fg-82-merge-queue-retry"
depends_on: ["fg-36", "fg-73"]
---

# 00 — Bounded Retry and Backoff for the Merge Queue (fg-82)

> Full suite: requirements in `01`, design in `02`, verification in `03`.

## Why this ticket exists

A provider-classified retryable merge failure (for example an `unknown`
mergeability state or a rate-limited call) currently marks the queue entry
`failed` immediately. The worker then stops considering it, so a transient
condition needs a human to re-enqueue (`fg-73` D1 / fg-36 D14). This ticket
requeues such an entry with exponential backoff until a bounded attempt cap,
then fails it terminally. Non-retryable failures keep today’s behavior.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for this medium-risk change.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #385, merged `96eaf751` | ☑ |
| Implementation completed | `ce9eeda3`; review fix `a47dc4d9` | ☑ |
| Verification results | `03` Results (backend 2807; real PG 296, 1 skipped; migration rollback 5; lint 0 errors) | ☑ |
| Suite closed | #385, merged `96eaf751`; `fg-73` D1 and `fg-36` D14 closed; this suite’s D1–D3 remain deferred | ☑ |

A merged planning PR is **plan merged**, not `done`. Set `status: done` only
after the implementation PR is merged and `03` has a dated Results row.

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Classify more provider failures as retryable (the current set is `unknown`/explicitly classified errors) | self | Reliability | fg-111 | done (fg-111 #449) |
| D2 | Operator-visible retry history per entry (the row keeps only the latest error and attempts) | self | Observability | follow-up | open |
| D3 | Force-now / manual bypass for a queued backoff window | self | Operations | fg-118 | in review (fg-118 #461) |

## Decisions needed from the user

*None. The defaults (3 attempts, 60s base, 1h cap, 1–10 attempts and 5–3600s
base clamps) are conservative and configurable.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
