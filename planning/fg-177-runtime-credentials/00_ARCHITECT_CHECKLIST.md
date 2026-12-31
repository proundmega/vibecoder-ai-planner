---
id: "fg-177"
title: "Per-Runtime Credentials Instead of Shared Node Trust (fg-54 D2)"
status: in_review
priority: "P1"
effort: "Large"
scope: "Both"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: 665
branch: "feat/fg-177-runtime-credentials"
depends_on: ["fg-54", "fg-155"]
---

# 00 — Per-Runtime Credentials Instead of Shared Node Trust (fg-177)

> **Full suite.** Owns status, deferred scope, readiness/completion gates and
> decisions. Requirements live in `01`, design and failure/security analysis
> in `02`, verification and results in `03`.

## Why this ticket exists

fg-54 authenticates a host with one shared node credential and selects a
runtime with the client-supplied `X-Agent-Runtime` header (fg-54 assumption
A5). A compromised runtime, or a node token leak, can therefore impersonate
sibling runtimes on the same host. `fg-54` recorded this as deferred item
**D2**; this suite implements it.

**Scope boundary.** Node credentials keep supervisor control-plane authority
(enrollment, config, declaration, credential issuance). Runtime-scoped data,
lease, claim, heartbeat and provider-config routes bind to a backend-issued
per-runtime credential. No review, merge, autonomy, QA or security gate is
weakened, and no new service/cloud/KMS/plugin is introduced.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security considerations for high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled (`fg-54` D2 note in `01`).
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan and implementation in review | PR #665 (branch `feat/fg-177-runtime-credentials`) | ☑ |
| Verification results | `03` Results row (2026-12-30) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up owned by this suite lives here exactly
once. `01`, `02`, `03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Admin UI / fleet metadata endpoint for runtime credential state (prefix, expiry, last used, revocation history) | self | Operations | follow-up | open |
| D2 | Distributed rate limiting for runtime credential issuance (the in-process enrollment limiter is per instance) | self | Abuse | follow-up | open |
| D3 | Automatic multi-generation credential overlap/grace so a live child can keep serving during supervision gaps (current rotation revokes the old credential immediately; the child reloads the rewritten 0600 file) | self | Runtime | follow-up | open |

## Decisions needed from the user

*No decisions require user input; the opt-in enforcement flag and default-legacy
compatibility are chosen to preserve existing deployments and tests.*

## Important design decisions

- Per-runtime credentials use the `rt_` bearer prefix, a SHA-256 hash, a short
  lookup prefix and a bounded expiry; the raw secret is returned once from the
  node-authenticated control route and never stored or audited.
- Rotation revokes the previous active credential in the same transaction
  (partial unique index enforces one active credential per runtime); node
  revoke, explicit revoke and admin runtime stop also revoke credentials.
- Enforcement is opt-in with `AGENT_RUNTIME_CREDENTIALS_ENFORCE=true`
  (default `false`, legacy node credential + `X-Agent-Runtime` preserved for
  rollback and existing tests). A presented runtime credential is always
  strictly bound to its runtime even while enforcement is off.
- TTL is bounded: `AGENT_RUNTIME_CREDENTIAL_TTL_SECONDS` default 86400 seconds,
  clamped to 300..604800 seconds.
- The Java supervisor obtains/stores credentials in 0600 per-runtime files
  after declaration, refreshes near expiry, passes only
  `AGENT_RUNTIME_CREDENTIAL_FILE` to children, and children reload the file on
  every request and retry once after a 401. `AGENT_RUNTIME_CREDENTIALS_ENABLED=false`
  is the agent-side rollback kill switch; without a file the child keeps the
  legacy node-credential path.

## Completion gate

- [ ] Every `FR*`/`NFR*` requirement is met and traced in `03`.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merges, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
