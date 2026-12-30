---
id: "fg-163"
title: "Per-Project Autonomy Policy Overrides"
status: in_review
priority: "P2"
effort: "Medium"
scope: "Both"
template: full
risk: "medium"
created: "2026-12-30"
updated: "2026-12-30"
pr: 647
branch: "feat/fg-163-autonomy-policy-overrides"
depends_on: ["fg-52", "fg-139", "fg-156"]
---

# 00 — Per-Project Autonomy Policy Overrides (fg-163)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

fg-52 added per-project autonomy policy columns for thresholds, required gates
and quotas, but the API validator, policy merge and project settings UI kept
those fields deferred to D10. Projects could only choose a tier, a template and
additive deny paths. This closes D10 so project owners can tune bounded
thresholds, additive required gates and quotas without weakening the fixed
baseline, mandatory gates or an enabled risk template.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for medium risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #647 (bundled with implementation) | ☐ |
| Implementation completed | PR #647 (`258442e4`, review fix `f8734fde`) | ☐ |
| Verification results | `03` Results row (2026-12-30) | ☑ |

A merged planning PR is **plan merged**, not `done`. Set `status: done` only
after the implementation PR is merged and `03` has a dated Results row.

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Policy change audit diff viewer and per-field rollout dashboard | self | Observability | none | open |

## Decisions needed from the user

*No decisions require user input; the design follows the existing fg-52 policy
and fixed-baseline patterns.*

## Completion gate

- [x] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
