---
id: "{{bp-XX-slug}}"
title: "{{Title}}"
status: planned          # planned | in_progress | in_review | done | deferred | cancelled
priority: "{{P0 | P1 | P2 | P3 | P4}}"
effort: "{{Small | Medium | Large}}"
scope: "{{Frontend | Backend | Both | Agent | Infra}}"
template: full           # full | light; use light for a small single-layer ticket
risk: "{{low | medium | high}}"
created: "{{YYYY-MM-DD}}"
updated: "{{YYYY-MM-DD}}"
pr: null                 # implementation PR only; planning PR goes in Status evidence
branch: null             # branch name once created
depends_on: []           # e.g. ["fg-30"]
---

# 00 — {{Title}} ({{id}})

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`. For a small single-layer ticket use
> `planning/lightweight/`.

## Why this ticket exists

{{2–4 sentences: the failure or gap, who it affects, what changes.}}

## Readiness gate (before implementation)

- [ ] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [ ] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for medium/high risk.
- [ ] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [ ] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [ ] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

Keep this factual and short; `check-planning.js` and `check-claims.js` check the structure.

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | {{PR #N / date, or n/a}} | ☐ |
| Implementation merged | {{PR #N + commit, or pending}} | ☐ |
| Verification results | {{`03` Results row, or n/a}} | ☐ |

A merged planning PR is **plan merged**, not `done`. Set `status: done` only
after the implementation PR is merged and `03` has a dated Results row.

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | {{item}} | {{self / fg-XX}} | {{Security / Observability / …}} | {{fg-XX / none}} | open |

States: `open`, `scheduled`, `done`, `dropped`.

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | {{question}} | {{A / B}} | {{A}} | |

If none: *No decisions require user input; the design follows existing
patterns.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
