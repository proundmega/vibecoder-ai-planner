---
id: "fg-150"
title: "Gitea Merge Support and Ticket Merge Action"
status: in_review
priority: "P1"
effort: "Medium"
scope: "Both"
template: full
risk: "high"
created: "2026-12-18"
updated: "2026-12-18"
pr: 597
branch: "feat/fg-150-gitea-merge-and-ticket-merge-action"
depends_on: ["fg-36", "fg-57", "fg-140", "fg-149"]
---

# 00 — Gitea Merge Support and Ticket Merge Action (fg-150)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The local Forgejo/Gitea validation proved review reads and Jenkins check
evidence, but merging is still blocked because `forgejo`/`gitea` advertise no
merge API. `MergeQueueService` rejects those providers before the checks gate,
and the ticket UI has no merge action calling the existing backend merge route.
Adding provider merge support plus a human Merge button lets the existing
exact-SHA, approval, checks, queue and audit gates run for local Git servers.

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
| Plan merged | PR #596 merged as `7a9b049c` | ☑ |
| Implementation completed | PR #597 code commits `4384b53a`, `873a08d0`, `92f1d8a7` | ☐ |
| Verification results | Backend `npm test` 240 suites / 3390 tests passed; `gitProviders.test.js`, `mergeService.test.js`, `mergeQueueService.test.js` targeted suites 217 tests passed; backend `npm run lint` 0 errors; frontend `npm test -- --run` 82 files / 798 tests passed; `ticketMergeAction.test.ts`, `ticketDetail.test.js`, `git.test.js`, `ticketCiPanel.test.ts` targeted tests passed; `npm run typecheck`, `npm run lint` 0 errors, `npm run build` passed; live local Gitea disposable repo wrong-head rejected and pinned-head merge returned matching `merge_commit_sha` (repo/token cleaned); credential hygiene and planning checks passed | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Agent push to local HTTP Gitea (HTTPS-only token policy) | fg-149 test | Security | separate opt-in or HTTPS proxy | open |
| D2 | Provider-neutral automated review comment publishing for Gitea (fg-138 D6) | fg-149 test | Integration | fg-138 D6 | open |
| D3 | Auto-merge policy configuration / merger-runtime onboarding for Gitea projects (existing `auto_merge_low_risk` flow may use the new provider capability once configured) | self | Automation | follow-up suite | open |
| D4 | Optional auto-delete of ticket branch after provider merge | self | UX | follow-up | open |

## Decisions needed from the user

*No blocking decisions; the human Merge button calls the existing backend merge
route and the reviewer model never receives direct merge authority.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
