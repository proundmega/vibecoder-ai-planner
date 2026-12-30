---
id: "fg-47"
title: "Independent Second Reviewer Pass"
status: done
priority: "P2"
effort: "Medium"
scope: "Both"
created: "2026-11-03"
updated: "2026-12-11"
pr: 542
branch: docs/fg-47-closeout
depends_on: ["fg-31", "fg-32", "fg-41"]
---

# 00 — Independent Second Reviewer Pass (fg-47)

> **Owns:** status, deferred scope, user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix
> (`03`), file operations (`04`).

**Flow change.** This ticket adds a second reviewer pass. It does not change
the primary reviewer (`fg-31`) or the fixer loop (`fg-32`); it plugs into both.

**Delivery scope (2026-12-11).** `fg-37` is postponed. The runner, aggregation
and blocking policy do not need the evaluation harness; calibration and
false-positive tuning stay deferred with `fg-37`. This suite is in the current
three-suite delivery scope (`fg-31`, `fg-47`, `fg-52`).

## Why this ticket exists

The primary reviewer and the author can share the same model family, prompt
style and blind spots. A same-model reviewer in a fresh context is still
useful — it catches consistency and traceability issues — but it is not a
decorrelated second opinion. For higher-risk changes we want a second pass
with a different model/provider, a separate context and a different review
focus, followed by a triage step that merges findings and escalates real
disagreements to a human.

This is a flow change, not a model change: the win comes from independence,
evidence and triage, not from adding another generic reviewer to every PR.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | planning suite merged before implementation; slice 1 in #517 | ☑ |
| Implementation merged | 03 Results — #517 (slice 1), #535 (decision API), #536 (runner), #540 (D8); final merge `512fe8aa` | ☑ |
| Verification results | 03 Results — slice 1 + slice 2a + slice 2b + D8 (backend 3144/219; agent 1415; frontend 748/75; Jenkins PR-536 #7 and PR-540 #3; final merge `512fe8aa`) | ☑ |
| Slice 2a implementation | `cec25656`; decision endpoint merged (#535) | ☑ |
| Slice 2b implementation | #536 merged (`90df64d5`): runner, blocking/fix handoff and pass events | ☑ |
| D8 implementation | #540 merged (`512fe8aa`): previous second-pass findings carried into the re-review | ☑ |

## Readiness gate

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement
- [x] `02` records the current-state audit and the chosen design
- [x] `03` has a verification-matrix row for every `FR*`/`NFR*`
- [x] Deferred register below is complete
- [x] Review policy is applied (`planning/README.md` §Review policy)

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Third reviewer / cross-provider calibration pass | fg-37 | Evaluation | fg-37-agent-evaluation-harness | open |
| D2 | Reviewer quality scoring and calibration corpus | fg-37 | Evaluation | fg-37-agent-evaluation-harness | open |
| D3 | Per-project second-reviewer policy and overrides | fg-45 | Configuration | DONE/fg-45-ticket-quality-gates | open |
| D4 | Cost accounting and hard budget for the second pass | fg-38 | Cost | DONE/fg-38-harness-budgets-routing | open |
| D5 | Auto-tune trigger policy from escaped defects | fg-37, fg-41 | Evaluation | fg-37-agent-evaluation-harness / DONE/fg-41-harness-observability | open |
| D6 | Cross-provider second-pass credentials (a provider family different from the primary) | self | Integration | fg-162 (`planning/fg-162-independent-review-hardening`) | open — core records `provider_unavailable` and falls back; promoted to fg-162 (in review #646) |
| D7 | Per-pass token/time cap enforcement | self | Cost | fg-162 (`planning/fg-162-independent-review-hardening`) | open — slice 1 parses the caps; enforcement needs usage accounting; promoted to fg-162 (in review #646) |
| D8 | Incremental re-review with the second pass's prior findings | self | Quality | done in #540 (`512fe8aa`): the decision returns the prior second findings and the agent feeds them into the prompt | done (#540, `512fe8aa`) |
| D9 | Security-sensitive finding and cap-exhaustion escalation | self | Safety | fg-162 (`planning/fg-162-independent-review-hardening`) | open — disagreement escalates today; critical findings already block via the fix loop; promoted to fg-162 (in review #646) |
| D10 | Resolve `unknown_primary` as a fallback instead of claiming independence | reviewer | Evaluation | done in #536 (`6903c0a2`): `resolvePass` reports `unknown_primary` and `independent: false` without the primary identity | done (#536, `90df64d5`) |
| D11 | Gate consumers on `decision.run`; the decision response still resolves a pass when `run=false` | reviewer | API safety | the runner gates on `run`; the response shape remains a documented footgun for future consumers | open |
| D12 | Define `secondPassSchema` before `module.exports` | reviewer | Style | done in #536 (`6903c0a2`): the schema is declared before the export block | done (#536, `90df64d5`) |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Default mode | off / advisory / blocking | `off` initially, then `advisory` on high-risk changes | `off` default; `advisory` on high-risk; `blocking` opt-in |
| 2 | Trigger policy | every PR / high-risk only / disagreement only | high-risk + primary/second disagreement | high-risk + disagreement |
| 3 | Model/provider choice | fixed pair / per-project / cheapest different family | different family from the primary, configurable | different family/provider, configurable |

## Completion gate

- [x] Every in-scope `FR*`/`NFR*` acceptance statement in `01` is met; the deferred sub-parts are in the register
- [x] Verification matrix in `03` is green and has a row for every requirement
- [x] `03` Results has a dated, non-placeholder row
- [x] `status` is `done` only after the implementation PR merged, and `pr` is set
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match `00`
- [x] Review record in `03` shows all blocking findings resolved
- [x] Deferred register reflects what was actually left out
