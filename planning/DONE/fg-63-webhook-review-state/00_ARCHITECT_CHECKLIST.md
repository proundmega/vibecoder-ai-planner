---
id: "fg-63"
title: "Webhook Review and Merge Ingestion"
status: done
priority: "P2"
effort: "Large"
scope: "Backend"
created: "2026-11-29"
updated: "2026-12-02"
pr: 333
branch: "feat/fg-63-d14-notification-bell"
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
| Plan merged | #299, merged `f633d03` | ☑ |
| Implementation completed | A1 `a7cd99f`; A2 `5ce835a5`; B1a `c42a09cc`; B1b `2a015c84`, `776f2ff0`, `0970e02a`; B2a `d011eb4e`, `38cfd1c8`; B2b `cb81d164` (merged as `72cd8b80`, #323); B2b-guard `5cd87946`, review fix `5ee52b1a`; B2c `42cc0ced`, review fix `4a35f8b0`; C `1245cad2`, review fix `81428c13`, new-round fix `1338948e`, round-fallback test `feaae0e2`; D14 `52261510`, review fix `43a60f7f`, popup fix `bc3075df`; D9 `092596de` live smoke | ☑ |
| Verification results | `03` → Results (D14 popup follow-up: 195/2669 unit; full integration 31 suites/268 tests, 1 skipped; frontend 636; contract 40; live Forgejo 9.0.3 smoke 1/1; lint 0 errors) | ☑ |
| Suite closed | #333, merged `fd1a37c4`; D1–D7 remain deferred (D8 is fg-66 #339) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | GitHub App-level (installation) webhook ingestion with the app secret | self | Integration | follow-up | open |
| D2 | Frontend webhook setup/rotate form and a delivery audit viewer | self | UX | fg-64 (form), fg-65 (viewer) | done (form fg-64 #334/#342; viewer fg-65 #337/#345) |
| D3 | Automatic ticket status/phase transition on merge | self | Integration | fg-36 owns the merge lifecycle | open |
| D4 | Bitbucket Cloud/Server provider and its webhook signature scheme | self | Integration | only if a project needs it | open |
| D5 | Webhook secret rotation grace window (accept the previous secret briefly) | self | Security | fg-71 | done (fg-71 #363; fg-71 in review) |
| D6 | Dedicated rate limiting and abuse controls beyond the 1 MiB body cap | self | Security | follow-up | open |
| D7 | Signed webhook replay window for providers whose signature has no timestamp | self | Security | document and revisit with provider headers | open |
| D8 | Delivery-table retention/pruning job and metrics | self | Observability | fg-66 | done (fg-66 #339) |
| D9 | Live Forgejo 9.0.3 webhook evidence: a disposable `codeberg.org/forgejo/forgejo:9.0.3` container (9.0.3+gitea-1.22.0), scratch DB/project/repo/ticket, and a real changes-requested review delivered a signed webhook. Forgejo must allow the receiver host via `webhook.ALLOWED_HOST_LIST`; without it the delivery is dropped before the receiver and no row is written. The receiver applied the delivery (`pull_request_review`/`reviewed`), moved the ticket to `in_progress`/`changes_requested`, set `reviewed_sha`/`fix_branch`, created one human fix request with the review body and URL, and wrote the project `git_review` notification (`reason: null`). Polling remains the unchanged fg-57 fallback. | self | Integration | phase C smoke | done (`092596de`) |
| D10 | Regenerate the tracked frontend client (`frontend/src/api/generated`) for the new webhook routes; unused until the D2 form | self | Developer experience | with D2 | done (B2b) |
| D11 | A crash after the delivery insert leaves `received`; the duplicate path returns it forever, so that delivery is lost. B2b treats a `received` row older than `GIT_WEBHOOK_RECEIVED_STALE_SECONDS` (default 300) as abandoned and reprocesses it, and marks a processing failure `failed` so the normal retry path applies. Polling remains the fallback. | review | Reliability | monitor in production | done (B2b) |
| D12 | A changes-requested review has no review body on the delivery row. Phase C includes the provider review body/findings in the fix request feedback, redacted with `redactText` and bounded (`MAX_REVIEW_FEEDBACK`), plus the review URL/number; when the provider omits the body, the URL/number and an open-the-review instruction are still passed. No raw body is stored on the delivery row. | review | Integration | phase C | done (C) |
| D13 | B2c hardening is a follow-up: delivery-id body-hash fallback, `_finish`/second-read DB failure cases, 401 no-row assertions and the GitLab service path. Keeping it out of the B2b lane is the lane-size control the review recommended. | review | Testing | B2c | done (`42cc0ced`, `4a35f8b0`) |
| D14 | The notification bell renders `git_review` with a state-aware label, preview and review link; the review opens synchronously before mark-read and the API, validator and inbox row are aligned. | review | UX | with D2 | done (`52261510`, `43a60f7f`, `bc3075df`) |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Auto-dispatch a fix on a human changes-requested review | yes through `fix_loop_mode` / never / auto only | Yes through `FixDispatchService`; `off` stays off and `manual`/`auto` may dispatch | Answered 2026-11-29 (operator, six-decision questionnaire): “Mode-gated handoff (Recommended)” |
| 2 | Merge behaviour | record `pr_state` + notify / auto-complete ticket | Record and notify; `fg-36` owns status/phase changes | Answered 2026-11-29 (operator, questionnaire): “Record + notify (Recommended)” |
| 3 | Secret provisioning | generate on connect / dedicated rotate endpoint / env secret | Dedicated owner/super-admin rotate endpoint, returned once | Answered 2026-11-29 (operator, questionnaire): “Dedicated rotate endpoint (Recommended)” |
| 4 | Provider scope | Forgejo/Gitea first / all three review providers | All three review-capable providers behind one receiver | Answered 2026-11-29 (operator, questionnaire): “All three (Recommended)” |
| 5 | GitHub App webhooks | include now / defer | Defer to D1; per-repo secrets cover the pilot | Answered 2026-11-29 (operator, questionnaire): “Defer to D1 (Recommended)” |
| 6 | Lane budget for this planning PR | operator exception / trim docs | Treat the 8-file/400-line cap as implementation-only; the five implementation lanes are each within it | Answered 2026-11-29 (operator, questionnaire): “Exempt planning docs (Recommended)” — planning docs exempt; the five code lanes stay capped |

### Operator answer record

On **2026-11-29** the operator answered the six-decision questionnaire in this
session. The exact selections were:

1. “Mode-gated handoff (Recommended)” — dispatch through `fix_loop_mode`.
2. “Record + notify (Recommended)” — set `pr_state` and notify; no auto-complete.
3. “Dedicated rotate endpoint (Recommended)” — owner/super-admin, secret shown once.
4. “All three (Recommended)” — GitHub, Forgejo/Gitea and GitLab.
5. “Defer to D1 (Recommended)” — GitHub App webhooks are not in phase 1.
6. “Exempt planning docs (Recommended)” — this docs-only PR is exempt; the five code lanes stay capped.

These answers are the operator-recorded exception required by decision 6.
