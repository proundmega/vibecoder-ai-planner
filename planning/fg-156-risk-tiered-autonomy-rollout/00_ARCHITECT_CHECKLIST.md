---
id: "fg-156"
title: "Risk-Tiered Auto-Approval Rollout and Audit Sampling"
status: in_review
priority: "P1"
effort: "Large"
scope: "Both"
template: full
risk: "high"
created: "2026-12-18"
updated: "2026-12-18"
pr: 606
branch: "feat/fg-156-risk-tiered-autonomy-rollout"
depends_on: ["fg-139", "fg-52", "fg-37", "fg-151", "fg-153"]
---

# 00 — Risk-Tiered Auto-Approval Rollout and Audit Sampling (fg-156)
> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists
`fg-139` supplies the merger role, canary keys, evidence gate and merge queue,
and `fg-52` supplies shadow/risk assessment. To run many projects efficiently
without a blanket "approve everything" switch, the operator needs explainable
risk tiers/policy templates, staged multi-project cohorts with pause triggers,
a deterministic human audit-sampling queue for auto-approved work, and outcome
metrics that show whether autonomy is actually safe. `fg-156` builds on
`fg-139`; it does not weaken its baseline, evidence gate or canary controls.

## Relationship to fg-139
`fg-139` remains the owner of the merger role, canary stage/allowlist,
`autonomy_canary_evidence`, daily caps and live shadow smoke (D14). This suite
adds risk-tier templates, cohort rollout/pause criteria (fulfilling the rollout slice of `fg-139` D1; only multi-tenant scheduling remains there),
audit sampling and outcome reporting, and depends on `fg-139` readiness; no
non-shadow tier is enabled until current `fg-139` evidence and D14 are in place.

## Readiness gate (before implementation)
- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence
| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #602 merged as `359ed90d` | ☑ |
| Implementation completed | PR #606 (`a3f1c36d`, `b0dbbfd2`, `b5e448f7`) | ☐ |
| Verification results | `bash scripts/verify-local.sh` passed: backend 261 suites / 3587 tests with coverage; frontend 89 files / 841 tests with coverage; lint/typecheck/build, API contract, generated artifacts and planning checks; agent 1629 tests (10 skipped); `node planning/verify-matrix.js --suite fg-156 --timeout 900` 7/7 passed; migration 093 forward/rollback verified in a rolled-back pilot PostgreSQL transaction (objects/columns absent after rollback; fg-52/fg-139 tables preserved) | ☑ |

## Deferred register (canonical)
| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Learned/adaptive risk scoring or model-calibrated thresholds beyond deterministic rules | self | Evaluation | follow-up suite | open |
| D2 | External alerting/paging channels for audit samples and autonomy incidents | self | Notifications | follow-up suite | open |
| D3 | Automatic rollback triggered directly by a sample veto (initial revision records veto + incident/handoff) | self | Safety | follow-up | open |
| D4 | Cross-project/org-level policy inheritance and custom quota overrides | self | Policy | follow-up | open |
| D5 | ML/statistical calibration modeling and provider routing tuning (fg-37/fg-38) | self | Evaluation | follow-up | open |
| D6 | Bulk human review actions across multiple sampled/exception tickets | self | UX | follow-up | open |
| D7 | Provider-specific risk nuances beyond shared baselines or repo-profile rules | self | Providers | follow-up | open |

## Decisions needed from the user
*No blocking decisions: defaults remain conservative (`off`/human). Auto-approval
is risk-tiered rather than a blanket 90% target; high/critical/unknown changes
and the fixed security baseline remain human-only. Audit samples are
deterministic and can be configured per policy template; sample veto is
auditable and hands merged changes to the existing incident/rollback process.*

## Completion gate
- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
