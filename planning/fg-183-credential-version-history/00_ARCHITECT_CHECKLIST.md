---
id: "fg-183"
title: "Credential Version History and Rollback"
status: in_review
priority: "P2"
effort: "Medium"
scope: "Both"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: 666
branch: "feat/fg-183-credential-version-history"
depends_on: ["fg-54"]
---

# 00 — Credential Version History and Rollback (fg-183)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

fg-54's provider registry stores fleet credentials in `provider_credentials`
with one encrypted `api_key_encrypted` column and a `version` counter. Rotating
a key overwrote the only copy of the previous ciphertext, so an operator could
not inspect credential history or recover from a bad rotation without creating a
new credential and re-pointing models. This implements fg-54 D12 on the existing
`provider_credentials` owner only.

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
| Plan merged | n/a (planning docs bundled with implementation PR #666) | ☑ |
| Implementation merged | PR #666 (open, unmerged) | ☐ |
| Verification results | `03` Results row (2026-12-30) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Rollback of non-secret metadata (`provider_type`, `base_url`, `status`) as a full snapshot restore instead of secret-only rollback | self | Product | none | open |
| D2 | External KMS/HSM-backed version storage or cross-region replication of encrypted versions | self | Security / Infrastructure | none | open |
| D3 | Version history for legacy `project_credentials` or other non-fleet secret owners | self | Scope | none | open |

## Decisions needed from the user

*No decisions require user input; the design follows existing fg-54 registry
ownership, local AES-256-GCM encryption and current admin UI patterns.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
