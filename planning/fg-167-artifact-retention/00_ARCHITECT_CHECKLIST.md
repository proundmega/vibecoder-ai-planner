---
id: "fg-167"
title: "Per-Project Artifact Retention"
status: in_review
priority: "P1"
effort: "Medium"
scope: "Both"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: 659
branch: "feat/fg-167-artifact-retention"
depends_on: ["fg-42", "fg-41", "fg-44", "fg-58"]
---

# 00 — Per-Project Artifact Retention (fg-167)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

fg-42 shipped a project privacy policy with `artifact_retention_days`, but
nothing consumed it and no project could opt in safely without risk of
deleting existing artifacts on upgrade. Event retention (fg-41) and on-disk
workspace deletion (fg-44/fg-58) cover other data, leaving uploaded ticket
attachments, QA evidence reports, repo-profile validation outputs, evaluation
reports and terminal run checkpoints unbounded. This ticket makes artifact
retention real with an explicit opt-in switch, bounded cleanup worker, safe
file deletion and audit counts only.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled (`fg-42` D8 remains owned by the done suite until merge).
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #659 (open; bundled with implementation) | ☐ |
| Implementation completed | PR #659 (`22cead9b`, fix on top of `658a9d83`) | ☑ |
| Verification results | `03` Results row (2026-12-30, round 1 fix) | ☑ |

A merged planning PR is **plan merged**, not `done`. Set `status: done` only
after the implementation PR is merged and `03` has a dated Results row.

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Historical `ticket_planning` version retention (current planning documents remain live ticket data) | self | Retention | separate planning-content lifecycle ticket | open |
| D2 | Independent per-class retention windows (one opt-in project window applies to all covered artifact classes) | self | Retention | follow-up if projects need class-specific windows | open |
| D3 | Manual on-demand cleanup trigger and retention dashboard/status API | self | Observability | follow-up | open |
| D4 | External eval `logs_path` file lifecycle if a backend-managed log store is introduced | self | Storage | follow-up when a logs store exists | open |
| D5 | Cleanup Prometheus gauges beyond structured logs and `audit.privacy` events | self | Observability | follow-up | open |

## Decisions needed from the user

*No decisions require user input; the design follows the existing fg-42 policy
and privacy-panel patterns with an explicit opt-in default.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
