---
id: "fg-154"
title: "Project Intake and Roadmap Decomposition"
status: done
priority: "P1"
effort: "Large"
scope: "Both"
template: full
risk: "high"
created: "2026-12-18"
updated: "2026-12-30"
pr: 604
branch: "feat/fg-154-project-intake-roadmap-decomposition"
depends_on: ["fg-38", "fg-42", "fg-45", "fg-51", "fg-52", "fg-153"]
---

# 00 — Project Intake and Roadmap Decomposition (fg-154)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

Starting a new project still means manually writing tickets, acceptance
criteria, dependencies and planning templates. To run many ideas in parallel,
a human should be able to describe a project, get a bounded proposed roadmap
from a configured model, edit/approve it as a batch, and create real tickets
safely. Proposal generation must never create or execute tickets directly.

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
| Implementation merged | PR #604 (`c1247a89`; merged `5b446518`) | ☑ |
| Verification results | `bash scripts/verify-local.sh` passed: backend 249 suites / 3467 tests with coverage; frontend 87 files / 828 tests with coverage; lint/typecheck/build, API contract, generated artifacts and planning checks; agent 1622 tests; `node planning/verify-matrix.js --suite fg-154 --timeout 900` 7/7 passed; migration 091 apply/rollback verified in a rolled-back pilot PostgreSQL transaction | ☑ |

## Relationship to fg-182 (in review)

fg-182 implements D1: bounded multi-turn roadmap refinement with critique,
revised proposal/diff, turn cap, append-only audit and explicit apply/discard;
suggestions never mutate a proposal or create tickets automatically. D2–D6
remain in the deferred register below.

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Multi-turn conversational refinement/critic/re-planning loop | self | UX | fg-182-planning-coauthoring | scheduled (implemented in fg-182, in review; merge pending) |
| D2 | Cross-project epics and imports/exports (Jira, Linear, GitHub Issues) | self | Integration | follow-up suite | open |
| D3 | Automatic roadmap synchronization when codebase or priorities change | self | Automation | follow-up | open |
| D4 | Direct auto-creation or auto-approval/auto-execution of generated tickets | self | Safety | deliberately excluded | open |
| D5 | Custom per-project decomposition schemas/hierarchical work breakdown > epics/tickets | self | Product | follow-up | open |
| D6 | Proposal cost/effort calibration against actual outcomes (fg-37/fg-38) | self | Cost | follow-up | open |

## Decisions needed from the user

*No blocking decisions; generated proposals are drafts and require explicit
batch approval before any ticket is created. Ticket creation itself stays
bounded and transactional; a human chooses the proposal size/caps and may
approve the roadmap while leaving individual execution to the autonomy policy.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
