---
id: "fg-162"
title: "Independent Review Hardening: Cross-Provider Credentials, Cap Enforcement and Escalation"
status: in_progress
priority: "P2"
effort: "Medium"
scope: "Both"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: null
branch: "feat/fg-162-independent-review-hardening"
depends_on: ["fg-47", "fg-32", "fg-41", "fg-54"]
---

# 00 — Independent Review Hardening (fg-162)

> **Owns:** status, status evidence, readiness/completion gates, deferred
> register, user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix (`03`).

## Why this ticket exists

`fg-47` shipped the second reviewer pass but explicitly deferred three safety
items in its DONE deferred register: D6 cross-provider credentials, D7 per-pass
token/time cap enforcement and D9 security-sensitive/cap-exhaustion escalation.
This suite promotes and implements those items without changing default-off
behavior or weakening review/merge gates. Relation: `planning/DONE/fg-47-independent-review-pass/`
`00` D6/D7/D9 now point here.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, assumptions and change impact
- [x] `02` has current-state audit, failure modes and security considerations
- [x] `03` has a verification-matrix row for every requirement
- [x] Deferred register below is complete; `fg-47` history is only annotated
- [x] Review policy applied (`planning/README.md` §Review policy)

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan + implementation in review | PR pending; branch `feat/fg-162-independent-review-hardening` | ☐ |
| Verification results | pending final `verify-local.sh`, targeted backend/agent tests and planning checks | ☐ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Real provider live cross-family dogfood with two paid providers | self | Integration | follow-up | open |
| D2 | Per-project override of the second-pass provider/model (fg-45 D3 overlap) | fg-45 | Configuration | DONE/fg-45-ticket-quality-gates | open |
| D3 | Provider-reported cost cap in USD (uses token cap today) | fg-38 | Cost | DONE/fg-38-harness-budgets-routing | open |
| D4 | Dedicated notification type for review escalations (phase history + pass events record today) | self | Observability | follow-up | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Cross-provider credential source | env key / backend provider registry | backend-owned verified reviewer credential; never a new secret in prompts | backend registry |
| 2 | Cap exhaustion behavior | advisory fallback / escalate to human | escalate with explicit reason and both evidence sets; no extra provider call | escalate |
| 3 | Security-sensitive escalation | only critical / keyword+explicit classification | deterministic keyword/flag classification; non-security blocking keeps fix loop | keyword+flag |

## Completion gate

- [ ] Every `FR*`/`NFR*` is met with a green matrix row and dated `03` Results
- [ ] No non-waived `missing`/`partial` requirement gap
- [ ] `status: done` only after the implementation PR merges, and `pr` is set
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file
- [ ] Review record shows blocking findings resolved; deferred register final
