---
id: "fg-176"
title: "User API Token Lifecycle"
status: in_review
priority: "P2"
effort: "Medium"
scope: "Both"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: 669
branch: "feat/fg-176-user-api-token-lifecycle"
depends_on: ["fg-53"]
---

# 00 — User API Token Lifecycle (fg-176)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

AUTH-2 core personal/CI API tokens already shipped on `master` (migration
`095_user_api_tokens`, `UserApiTokenService`, `/api/v1/user/api-tokens`
create/list/revoke, PAT authentication middleware and tests). This suite closes
the remaining lifecycle gaps: secure owner-only rotation/refresh with atomic
single-winner concurrency and lineage metadata, account settings UI for token
management, validated fail-closed JWT session expiry, and typed OpenAPI/generated
contract artifacts.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [ ] Independent review complete (PR left unmerged for coordinator/human).

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | Bundled with PR #669 (open, unmerged) | ☐ |
| Implementation in review | PR #669 (open, unmerged) | ☐ |
| Verification results | `03` Results row (2026-12-30) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Rotation idempotency-key replay of the raw token (would require encrypted raw-token retention; currently a repeated/racing rotate returns 409 and the raw value is never recoverable) | self | Security / DX | none | open |
| D2 | Token-management rate limiting and bulk cleanup/expiry purge for old revoked/rotated rows | self | Security / Ops | none | open |
| D3 | Per-token last-used IP/user-agent audit and token usage dashboard | self | Observability | fg-41 | open |

## Decisions needed from the user

*No decisions require user input; the design extends the existing AUTH-2 token
model with additive rotation/UI/expiry validation and defaults remain
backward-compatible.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
