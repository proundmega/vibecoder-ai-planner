---
id: "fg-172"
title: "Evaluation Hardening: Large-File Diff and CI Regression Gate"
status: in_review
priority: "P2"
effort: "Medium"
scope: "Agent + CI"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: 655
branch: "feat/fg-172-eval-hardening"
depends_on: ["fg-37"]
---

# 00 — Evaluation Hardening: Large-File Diff and CI Regression Gate (fg-172)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

Closes the two open hardening items from fg-37 without rewriting its DONE
history: D6's large-file line-diff fallback treated every new line as added
(over-counting diffs and raising false tamper positives on large files), and
D5's fast eval regression gate was only a local script with no Jenkins stage.
This suite replaces the fallback with a bounded linear-space diff and wires the
gate into the existing Jenkins `Checks` area with fixed committed fixtures,
hermetic contract tests and explicit safe thresholds.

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
| Plan merged | PR #655 (bundled with implementation; open) | ☐ |
| Implementation completed | PR #655 (`37705787`) | ☐ |
| Verification results | `03` Results row (2026-12-30) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Consume live candidate eval report artifacts in CI/nightly once the full-corpus operator schedule exists; the current Jenkins stage uses fixed committed fixtures plus hermetic contract tests. | self | CI / Operations | fg-37 | open — live nightly corpus execution remains fg-37 D3 |
| D2 | Tune or expose the large-file Myers operation budget for very large diffs only if production eval files show a need; the current deterministic cap is fixed and tested. | self | Grading | none | open |

## Decisions needed from the user

*None; the scope follows fg-37 D5/D6 and existing gate defaults.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
