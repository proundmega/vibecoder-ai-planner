---
id: "fg-138"
title: "Reviewer Cycle Wiring"
status: in_review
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

fg-31 shipped the reviewer components in four slices, but nothing calls them:
`AgentApp` still constructs the legacy `ReviewProcessor`, `ReviewMode` has no
runtime caller, and the backend exposes no review-attempt routes or phase
reconciliation endpoint. Setting `REVIEW_HARNESS_MODE=opencode` therefore does
nothing. `fg-31` D5 is the last step that makes the "I don't check" flow real.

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
| 1 | Phase-filtered listing + reconcile endpoint | FR1, FR2 | in review (#526) |
| 2 | Review attempt/finding endpoints | FR3 | in review (#527) |
| 3 | Agent `ReviewWorker` + `AgentApp` wiring | FR4–FR7 | in review (#528) |

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan | `planning/fg-138-reviewer-cycle-wiring/01_ARCHITECT_REQUIREMENT.md` | ☑ |
| Verification results | `planning/fg-138-reviewer-cycle-wiring/03_ARCHITECT_IMPLEMENTATION.md` → Results (slice 1: backend 3089; slice 2: backend 3103; slice 3: backend 3111, agent 1400; frontend 748/75); Jenkins PR-526 #1/#2 SUCCESS at `7cffc2b3` | ☑ |
| Slice 1 implementation | PR #526 | ☑ |
| Slice 2 implementation | PR #527 | ☑ |
| Slice 3 implementation | PR #528 | ☑ |
| Implementation merged | pending | ☐ |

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
| D3 | Legacy `ReviewProcessor` removal after dogfood parity | fg-31 D3/D4 | Cleanup | follow-up; blocks on real-PR dogfood | open |
| D4 | Reviewer cost dashboards and per-project budgets | fg-38 | Observability | follow-up; attempt usage is recorded per review | open |
| D5 | Sandbox-owned review verification | fg-31 design | Security | follow-up; slice 3 uses the supervisor host verifier, so enable the harness only for trusted repositories until sandbox verification lands | open |
| D6 | Provider-neutral review publishing | self | Integration | follow-up; slice 3 publishes COMMENT reviews through GitHub, so self-hosted providers keep the ticket in review | open |
| D7 | Feed previous findings and the round into a re-review | fg-32 | Quality | follow-up; the prompt accepts them but the worker passes an empty list | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Default mode | legacy / opencode | `legacy`; enable `opencode` per project | pending |
| 2 | Legacy during bake | shadow / disabled / both writing | shadow while the harness proves parity | pending |

## Completion gate

- [ ] Every `FR*`/`NFR*` acceptance statement in `01` is met.
- [ ] The `03` verification matrix is green and maps every requirement.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] `status: done` only after all three slice PRs merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] fg-31 D5 is closed with a dated reference to this suite.
- [ ] Review record in `03` shows all blocking findings resolved.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
