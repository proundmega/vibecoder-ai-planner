---
id: "fg-98"
title: "Generated API Artifact Drift Check"
status: in_review
priority: "P3"
effort: "Small"
scope: "Infra"
template: light
risk: "low"
created: "2026-12-05"
updated: "2026-12-05"
pr: 414
branch: "feat/fg-98-generated-api-check"
depends_on: ["fg-92"]
---

# 00 — Generated API Artifact Drift Check (fg-98)

> Light suite: one check script, its wiring and tests; no runtime, API shape,
> DB, auth, permission or agent-boundary change.

## Why this ticket exists

`fg-92` added a test that the tracked OpenAPI spec matches the JSDoc, but the
regenerated frontend client can still drift because nothing regenerates it in
CI. This closes `fg-92` D1 with a check that regenerates both artifacts and
fails on any tracked or untracked change.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The check regenerates the backend spec and frontend client, then fails when any configured artifact is modified or newly generated. | A clean fixture passes; a modified tracked file and an added untracked model both exit 1 and name the path. |
| FR2 | The check runs in local verification and in the Jenkins checks, so drift cannot merge. | `scripts/verify-local.sh` and `Jenkinsfile` both invoke it; a test guards the two references. |
| NFR1 | The check inspects only the configured paths and supports command/path overrides for tests. | An unrelated file in the fixture does not fail the check. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Codegen is deterministic given the committed lockfiles. | CI would fail on formatting churn. | Regeneration produces no diff on `master`; the check was run before wiring. |
| A2 | Jenkins Setup installs both `node_modules` trees before the parallel checks. | The stage would miss `openapi`. | Setup stage runs `npm ci` in backend and frontend. |

## Change impact

`n/a` — CI/local tooling only; no runtime, API shape, DB schema, auth,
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
| Implementation completed | `a04c65e4`, review tests `827762c2` (#414, pending merge) | ☑ |
| Verification results | `03` → Results (backend 201/2842; frontend 72/692; script passes on master and fails on drift, including hidden untracked files) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Run the check only when API/spec paths change to save CI time | self | Developer experience | follow-up | open |

## Decisions needed from the user

*None.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
