---
id: "fg-181"
title: "Portfolio Attention Real-Time Stream and Persistent State"
status: in_review
priority: "P2"
effort: "Medium"
scope: "Both"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: 662
branch: "feat/fg-181-portfolio-attention-state"
depends_on: ["fg-153"]
---

# 00 — Portfolio Attention Real-Time Stream and Persistent State (fg-181)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

fg-153 closed the portfolio Mission Control surface with a polling-only
attention feed and no per-user read/dismiss state or saved views (D1/D3 in its
deferred register). Operators still wait for the poll interval to see new human
actions and cannot triage noisy items or keep a filtered view. This suite adds
a bounded authenticated SSE stream over the canonical attention feed plus
per-user presentation state and saved views, without creating a second action
store.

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
| Plan merged | Bundled in PR #662 (open review, not yet merged) | ☐ |
| Implementation merged | pending | ☐ |
| Verification results | `03` Results row (2026-12-30); PR #662 in review | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Multi-replica stream fan-out via shared pub/sub (current SSE polls the canonical feed per open connection per API instance) | self | Scalability | follow-up suite | open |
| D2 | External alert delivery (email, Slack, webhooks) and escalation digests | fg-153 D2 | Notifications | follow-up suite | open |
| D3 | Team/workspace shared saved views and digests beyond per-user views | fg-153 D3/D5 | Authorization | follow-up suite | open |
| D4 | Saved view rename/reorder UI and per-view update-by-id endpoint (named upsert covers save/replace) | self | UX | follow-up | open |
| D5 | Read/dismiss analytics and historical trend snapshots | fg-153 D6 | Observability | follow-up suite | open |

## Decisions needed from the user

*No blocking decisions; SSE uses the existing Bearer header through fetch
streaming (no token in URLs), and state/saved views are per-user presentation
metadata only. Source actions keep their existing authorization and audit.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
