---
id: "{{id}}"
title: "{{Title}}"
status: planned
priority: "{{P2}}"
effort: "Small"
scope: "{{Frontend | Backend | Both | Agent | Infra}}"
template: light          # light | full
risk: "{{low | medium}}"  # high always uses the full template
created: "{{YYYY-MM-DD}}"
updated: "{{YYYY-MM-DD}}"
pr: null
branch: null
depends_on: []
---

# 00 — {{Title}} ({{id}})

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.
> Design lives in `03` only when a step needs it. Use the full `00`–`03` when the
> change touches an API/DB contract, auth/permissions, a migration, an agent
> boundary, or more than one layer.

## Why this ticket exists

{{2–3 sentences: the failure or gap, who it affects, what changes.}}

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | {{what the system must do}} | {{observable pass/fail condition}} |
| NFR1 | {{safety, performance or operability constraint}} | {{observable condition}} |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | {{what must be true for this fix to work}} | {{what breaks if it is false}} | {{test or accepted risk}} |

If none: *No material assumptions — {{one-line reason}}.*

## Change impact

`n/a` for this template (single-layer). If any API/DB/auth/migration/
agent-boundary area is affected, use the full `planning/01_ARCHITECT_REQUIREMENT.md`
instead.

## Readiness gate (before implementation)

- [ ] Scope is one layer and the root cause is understood.
- [ ] Every requirement has a testable acceptance statement.
- [ ] Assumptions are listed (or explicitly none) with a validation path.
- [ ] The verification command/test is identified.
- [ ] No API, database, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | {{PR #N / date, or n/a}} | ☐ |
| Implementation completed | {{PR #N + commit, or pending}} | ☐ |
| Verification results | {{`03` Results row, or n/a}} | ☐ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | {{item}} | {{self / fg-XX}} | {{Security / Observability / …}} | {{fg-XX / none}} | open |

## Decisions needed from the user

*None.* {{If a decision blocks implementation, add it here and answer it before
starting.}}

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
