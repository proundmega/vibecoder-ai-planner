---
id: "fg-178"
title: "Eval Hidden Tests and Removed-Test Analysis"
status: in_progress
priority: "P1"
effort: "Medium"
scope: "Agent"
template: full
risk: "medium"
created: "2026-12-30"
updated: "2026-12-30"
pr: null
branch: "feat/fg-178-eval-hidden-tests"
depends_on: ["fg-37"]
---

# 00 — Eval Hidden Tests and Removed-Test Analysis (fg-178)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

fg-37 delivered objective evaluation grading but left D4 open: test integrity
could only detect deleted test files and added skip/only markers. Modified tests
could silently remove assertions or declarations, and tasks could not define
hidden tests that run only after the candidate finishes. This closes fg-37 D4
without changing tasks that do not opt in.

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
| Planning/implementation PR | Pending PR (branch `feat/fg-178-eval-hidden-tests`) | ☐ |
| Verification results | `03` Results row (pending PR) | ☐ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Hidden-test discovery for arbitrary external repos / packaging hidden suites outside the corpus directory | self | Grading | operator follow-up | open — hidden files are trusted corpus assets under `hidden/` loaded at grading time; external repo-specific harnesses stay out of scope |
| D2 | Streaming/Myers large-file line diff and full movement-aware diff limits | fg-37 D6 | Grading | fg-37 follow-up | open — fg-178 adds an O(n) multiset fallback for large evals and bounded removed-test analysis; streaming/Myers and exact moved-line counts remain deferred |

## Decisions needed from the user

*No decisions require user input; defaults preserve existing eval behavior and
hidden tests are opt-in per task.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
