---
id: "fg-184"
title: "Deployment Env Migration Tool and Env-Only Compose Policy"
status: in_progress
priority: "P2"
effort: "Medium"
scope: "Infra"
template: full
risk: "medium"
created: "2026-12-31"
updated: "2026-12-31"
pr: null
branch: "feat/fg-184-env-migration-tool"
depends_on: []
---

# 00 — Deployment Env Migration Tool and Env-Only Compose Policy (fg-184)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

Deployment packages ship updated `.env.example` templates and generated Compose
files on every release, but operators with an existing server or agent `.env`
must manually copy new flags from the new template without overwriting local
values. Missing a flag is easy and silently falls back to an interpolated
default. At the same time, editing generated Compose files is an attractive but
wrong way to set new flags because the next release regenerates them. This
ticket adds a portable env migration/diff tool for server and agent packages
plus a policy check that keeps operator settings in `.env` files and
interpolated Compose entries.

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
| Plan merged | n/a (bundled with implementation PR) | ☐ |
| Implementation merged | pending (implementation PR open) | ☐ |
| Verification results | `03` Results row (2026-12-31) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Automatic deploy-time `.env` rewrite opt-in | self | Operability | none | open |
| D2 | Automatic pruning/deprecation of unknown `.env` keys and interactive merge UI | self | Developer experience | none | open |
| D3 | Per-project/frontend env migration profiles | self | Developer experience | none | open |

## Decisions needed from the user

*No decisions require user input; the approved design uses a portable Bash CLI,
explicit `--write`, preserved unknown keys, masked diff output, and deploy-time
warnings rather than automatic rewrites.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
