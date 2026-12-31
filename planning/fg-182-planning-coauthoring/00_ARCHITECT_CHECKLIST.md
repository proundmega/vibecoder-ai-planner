---
id: "fg-182"
title: "Planning Co-authoring: Roadmap Refinement and AI Plan Drafting"
status: in_review
priority: "P2"
effort: "Large"
scope: "Both"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: 668
branch: "feat/fg-182-planning-coauthoring"
depends_on: ["fg-154", "fg-45", "fg-38", "fg-42", "fg-51"]
---

# 00 — Planning Co-authoring: Roadmap Refinement and AI Plan Drafting (fg-182)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

fg-154 added bounded idea-to-roadmap proposal generation and draft batch
approval, but left conversational refinement/critic/re-planning as D1. fg-45
added the readiness and planning-template gates, but left AI-assisted plan
drafting with assumptions and failure modes as D1. Both deferred items share
the same safe co-authoring shape: reuse the existing configured provider,
privacy, budget and redaction plumbing; produce only a bounded preview; and
require an explicit human action to change proposal or planning state. This
suite closes both deferrals without weakening the draft-only, human-approval,
readiness or traceability gates.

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
| Plan merged | n/a (planning suite bundled with implementation PR #668) | ☐ |
| Implementation merged | n/a (PR #668 open, unmerged) | ☐ |
| Verification results | `03` Results rows (2026-12-30; PR #668) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Multi-file/bulk planning-document drafting (draft a full template suite in one request) | self | Product | follow-up suite | open |
| D2 | Streaming/progressive refinement and draft preview UX | self | UX | follow-up suite | open |
| D3 | Draft retention/cleanup policy for stored refinement turns and planning drafts | self | Operations | follow-up suite | open |
| D4 | Optional hand-authored planning template schema authoring with co-authoring hints | self | Product | follow-up suite | open |
| D5 | Calibrate refinement/draft cost against actual ticket outcomes (fg-37/fg-38) | self | Cost | follow-up suite | open |

## Decisions needed from the user

*No blocking decisions. Generated refinement suggestions and planning drafts
are previews. Applying a refinement only changes a draft proposal revision;
applying a planning draft only writes a planning file version. Neither action
creates tickets, approves a plan or bypasses readiness/traceability gates.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
