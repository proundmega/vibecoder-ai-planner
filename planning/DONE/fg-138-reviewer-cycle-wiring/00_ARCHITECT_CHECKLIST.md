---
id: "fg-138"
title: "Reviewer Cycle Wiring"
status: done
priority: "P2"
effort: "Large"
scope: "Both"
risk: "medium"
created: "2026-12-11"
updated: "2026-12-11"
pr: 526
branch: "feat/fg-138-reviewer-cycle-wiring"
depends_on: ["fg-31", "fg-32", "fg-36", "fg-137"]
---

# 00 — Reviewer Cycle Wiring (fg-138)

> **Owns:** status, deferred scope, user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix
> (`03`).

## Why this ticket exists

fg-31 shipped the reviewer components in four slices, but when this ticket was
written nothing called them: `AgentApp` still constructed the legacy
`ReviewProcessor`, `ReviewMode` had no runtime caller, and the backend exposed
no review-attempt routes or phase reconciliation endpoint. Setting
`REVIEW_HARNESS_MODE=opencode` therefore did nothing. This suite wires them and
closes `fg-31` D5, making the "I don't check" flow real.

The wiring is one flow change with three independently shippable slices:

1. **Phase safety (backend).** A `status=review` listing filtered by
   `phase=review`, plus an idempotent `POST /tickets/:id/phases/reconcile`.
2. **Attempt surface (backend).** Start/reuse, complete and fail endpoints for
   `ticket_review_attempts` plus findings, so the agent can write the evidence
   fg-32 already consumes.
3. **Agent cycle (agent).** `ReviewWorker`: list phase-filtered review tickets,
   build the prompt, clone the PR head, run `ReviewTicketProcessor`, publish a
   COMMENT review, reconcile the phase and hand `request_changes` to fg-32;
   `REVIEW_HARNESS_MODE=opencode` selects it and legacy runs otherwise.

## Delivery plan

| Slice | Scope | Requirement(s) | Status |
|---|---|---|---|
| 1 | Phase-filtered listing + reconcile endpoint | FR1, FR2 | merged (#526 `b405efb9`; contract #529 `33e18726`) |
| 2 | Review attempt/finding endpoints | FR3 | merged (#527 `33c9c5b5`; atomicity #530 `cf145afb`) |
| 3 | Agent `ReviewWorker` + `AgentApp` wiring | FR4–FR7 | merged (#528 `7736077b`; approve binding #531 `8331217d`) |

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan | `planning/DONE/fg-138-reviewer-cycle-wiring/01_ARCHITECT_REQUIREMENT.md` | ☑ |
| Implementation | #526 `b405efb9`, #527 `33c9c5b5`, #528 `7736077b`, #529 `33e18726`, #530 `cf145afb`, #531 `8331217d` | ☑ |
| Verification results | `planning/DONE/fg-138-reviewer-cycle-wiring/03_ARCHITECT_IMPLEMENTATION.md` → Results (merged tree `8331217d`: backend 3117/216, agent 1400, frontend 748/75; planning 8/8, 0 claims; generated current); Jenkins PR-530 #3 (`d3076962`) and PR-531 #3 (`6c9b05d8`) SUCCESS | ☑ |
| Merge | #526-#531 merged; final `8331217d`; fg-31 D5 and fg-137 D1 closed; D8 closed by #534 (`9b47baec`); D1-D7 deferred | ☑ |

## Readiness gate

- [x] `01` has numbered `FR*`/`NFR*` requirements with testable acceptance.
- [x] `02` records the current-state audit and the chosen design.
- [x] `03` has a verification-matrix row for every requirement.
- [x] Existing infrastructure checked first: fg-31 components, stores and
      routes already exist; this ticket extends them.
- [x] No database schema change is required (attempt/finding tables shipped in
      migration 062/082).

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Reviewer identity for `APPROVE`/`REQUEST_CHANGES` | fg-31 | Security | follow-up; Phase 1 stays COMMENT-only | open |
| D2 | Inline review comments for commentable diff lines | fg-31 | UX | follow-up; findings stay in the summary body | open |
| D3 | Legacy `ReviewProcessor` removal after dogfood parity | fg-31 D3/D4 | Cleanup | DONE/fg-157-retire-legacy-reviewer | done — via fg-157 (#616, `a214872c`) |
| D4 | Reviewer cost dashboards and per-project budgets | fg-38 | Observability | follow-up; attempt usage is recorded per review | open |
| D5 | Sandbox-owned review verification | fg-31 design | Security | follow-up; slice 3 uses the supervisor host verifier, so enable the harness only for trusted repositories until sandbox verification lands | open |
| D6 | Provider-neutral review publishing | self | Integration | follow-up; slice 3 publishes COMMENT reviews through GitHub, so self-hosted providers keep the ticket in review | open |
| D7 | Feed previous findings and the round into a re-review | fg-32 | Quality | follow-up; the prompt accepts them but the worker passes an empty list | open |
| D8 | Document the agent-only 400 on the approve route in OpenAPI | self | API docs | done in #534: the 400 and the attempt-binding 409 are documented; generated spec/client | done (#534, `9b47baec`) |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Default mode | legacy / opencode | `legacy`; enable `opencode` per project | `legacy` is the merged default; `opencode` is per-project opt-in |
| 2 | Legacy during bake | shadow / disabled / both writing | shadow while the harness proves parity | `REVIEW_LEGACY_SHADOW=true` is available; the operator chooses |

## Completion gate

- [x] Every `FR*`/`NFR*` acceptance statement in `01` is met.
- [x] The `03` verification matrix is green and maps every requirement.
- [x] `03` Results has a dated, non-placeholder row.
- [x] `status: done` only after all slice PRs (#526-#531) merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] fg-31 D5 is closed with a dated reference to this suite.
- [x] Review record in `03` shows all blocking findings resolved.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
