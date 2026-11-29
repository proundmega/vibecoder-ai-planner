---
id: "fg-63"
title: "Webhook Review and Merge Ingestion"
status: planned
priority: "P2"
effort: "Large"
scope: "Backend"
created: "2026-11-29"
updated: "2026-11-29"
pr: null
branch: null
depends_on: ["fg-57", "fg-32"]
---

# 00 — Webhook Review and Merge Ingestion (fg-63)

> Requirements, assumptions and change impact are owned by
> `01_ARCHITECT_REQUIREMENT.md`. The current-state audit and design are owned by
> `02_ARCHITECT_DESIGN.md`. Work order, verification matrix and review record
> are owned by `03_ARCHITECT_IMPLEMENTATION.md`. This document owns status,
> readiness, evidence, the deferred register and decisions only.

## Why this ticket exists

`fg-57` made Git providers provider-neutral but review and merge state only
changes when something polls the provider. A human review or merge performed in
Forgejo/Gitea, GitLab or GitHub is invisible until the next poll, and a
`changes_requested` verdict cannot start the `fg-32` fix loop. This ticket closes
`fg-57` **D10** with a signed, idempotent webhook receiver.

## Ownership boundaries

- `fg-32` owns `tickets.review_state`, fix requests and the review-to-fix
  transition. Webhooks call its services; they never write those columns.
- `fg-36` owns ticket status/phase changes and the merge lifecycle. Webhooks
  update `tickets.pr_state` only.
- `fg-57` owns the provider contract; this ticket adds optional webhook methods
  to it.
- `fg-62` owns the owner/super-admin Git read gate; the secret routes reuse it.

## Readiness gate (before implementation)

- [x] Problem, root cause and provider event flow are understood (`01`, `02`)
- [x] Every requirement has a testable acceptance statement (`01`)
- [x] Assumptions and change impact are canonical in `01`
- [x] Failure modes, security considerations and rollback are in `02`
- [x] Verification layers and commands are in `03`
- [x] API, database, auth, migration and agent-boundary impact is explicit

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | pending — this suite | ☐ |
| Implementation completed | pending | ☐ |
| Verification results | pending | ☐ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | GitHub App-level (installation) webhook ingestion with the app secret | self | Integration | follow-up | open |
| D2 | Frontend webhook setup/rotate form and a delivery audit viewer | self | UX | follow-up | open |
| D3 | Automatic ticket status/phase transition on merge | self | Integration | fg-36 owns the merge lifecycle | open |
| D4 | Bitbucket Cloud/Server provider and its webhook signature scheme | self | Integration | only if a project needs it | open |
| D5 | Webhook secret rotation grace window (accept the previous secret briefly) | self | Security | follow-up | open |
| D6 | Dedicated rate limiting and abuse controls beyond the 1 MiB body cap | self | Security | follow-up | open |
| D7 | Signed webhook replay window for providers whose signature has no timestamp | self | Security | document and revisit with provider headers | open |
| D8 | Delivery-table retention/pruning job and metrics | self | Observability | follow-up | open |
| D9 | Real Forgejo 9.0.3 smoke for the review-verdict webhook payload; polling remains the fallback if the verdict is not carried | self | Integration | phase C smoke | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Auto-dispatch a fix on a human changes-requested review | yes through `fix_loop_mode` / never / auto only | Yes through `FixDispatchService`; `off` stays off and `manual`/`auto` may dispatch | Proposed 2026-11-29: mode-gated handoff |
| 2 | Merge behaviour | record `pr_state` + notify / auto-complete ticket | Record and notify; `fg-36` owns status/phase changes | Proposed 2026-11-29: record only |
| 3 | Secret provisioning | generate on connect / dedicated rotate endpoint / env secret | Dedicated owner/super-admin rotate endpoint, returned once | Proposed 2026-11-29: dedicated endpoint |
| 4 | Provider scope | Forgejo/Gitea first / all three review providers | All three review-capable providers behind one receiver | Proposed 2026-11-29: all three |
| 5 | GitHub App webhooks | include now / defer | Defer to D1; per-repo secrets cover the pilot | Proposed 2026-11-29: defer |
| 6 | Lane budget for this planning PR | operator exception / trim docs | Treat the 8-file/400-line cap as implementation-only; the four implementation lanes are each within it | Proposed 2026-11-29: planning docs exempt |
