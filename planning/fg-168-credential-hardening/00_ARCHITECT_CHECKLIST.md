---
id: "fg-168"
title: "Credential Hardening: Project Membership Scoping and Legacy Repo-Profile Scrubbing"
status: in_progress
priority: "P1"
effort: "Medium"
scope: "Backend"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: null
branch: "feat/fg-168-credential-hardening"
depends_on: ["fg-39", "fg-53"]
---

# 00 — Credential Hardening (fg-168)

> **Owns:** status, status evidence, readiness/completion gates, deferred
> register, user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix (`03`).

## Why this ticket exists

Two security follow-ups stayed open in DONE suites: `fg-53` D13, where the
project credential decrypt route checked authentication but not project
membership, and `fg-39` D15, where legacy literal credentials remain stored at
rest in repo profile and validation snapshots (read-time redaction only). This
suite closes both without rewriting the DONE history; after merge the original
registers receive reconciliation notes.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, assumptions and change impact
- [x] `02` has current-state audit, failure modes and security considerations
- [x] `03` has a verification-matrix row for every requirement
- [x] Deferred register below is complete; `fg-39`/`fg-53` history stays intact
- [x] Review policy applied (`planning/README.md` §Review policy)

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Implementation in review | PR pending creation | ☐ |
| Verification results | `03_ARCHITECT_IMPLEMENTATION.md` | ☐ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Reconcile `fg-53` D13 and `fg-39` D15 registers with a merge note after this PR merges | self | Documentation | `planning/DONE/fg-53-agent-enrollment/`, `planning/DONE/fg-39-repo-environment-profiles/` | open |
| D2 | Encrypt repo-profile secrets at rest instead of redacting legacy literals | self | Security | new ticket | open |
| D3 | Add full HTTP real-DB route tests for credential membership to the bash integration suite | self | Testing | follow-up | open |

## Decisions needed from the user

*No decisions require user input; the design follows existing project access
and redaction patterns.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merges, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.
