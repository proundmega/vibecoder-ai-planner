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

## Why this ticket exists

`fg-57` made Git providers provider-neutral but review and merge state only
changes when the agent, a human, or a refresh calls the provider. A human review
or merge performed in Forgejo/Gitea, GitLab or GitHub is invisible until the
next poll, and a `changes_requested` review cannot start the `fg-32` fix loop.
This ticket closes `fg-57` **D10** with a signed, idempotent webhook receiver
that records provider events, keeps `tickets.pr_state` accurate and hands a
human changes-request to the existing fix dispatch path.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A project owner or super admin can generate and rotate one webhook secret per connected repository; the secret is encrypted at rest and returned in plaintext once. | Rotating stores a new encrypted value, the response contains the URL and secret once, a later read reports only `configured: true`, and a member/project admin cannot rotate it. |
| FR2 | The receiver accepts GitHub, Forgejo/Gitea and GitLab webhooks only after provider-specific verification over the raw body. | GitHub/Forgejo/Gitea HMAC-SHA256 and GitLab token checks pass with a valid secret; missing, wrong or malformed signatures return 401 and write no delivery or ticket row. |
| FR3 | A provider delivery is processed at most once and a failed delivery can be retried. | A repeated `X-*-Delivery`/`X-Gitlab-Event-UUID` returns 200 without a second ticket write; a processing error returns 500, records `failed`, and a retry reprocesses it. |
| FR4 | An event can change only the repository and project that own it. | A payload for another `owner/repo`/`path_with_namespace`, or a ticket whose `pr_url`/branch is outside the connected project, is recorded as `ignored` with no ticket update. |
| FR5 | Review-request open, draft, reopen, close and merge events keep `tickets.pr_state` accurate. | `opened/reopened/synchronize → open`, `converted_to_draft → draft`, an unmerged close → `closed`, a merge → `merged`; ticket status and phase are never changed by a webhook. |
| FR6 | A human `changes_requested` review starts a fix request only through the existing fix-loop policy. | With `fix_loop_mode=manual/auto` a changes-requested event creates one fix request through `FixDispatchService`/`FixRequestService`; with `off` it makes no request; approval and comment events never create one. |
| FR7 | Merge, close and changes-requested events notify the project audience without leaking payload or secret data. | The project owner and members with `AGENT_READ` receive one notification that states the provider and review URL only; no secret, token, raw body or reviewer email is stored or logged. |
| FR8 | Every accepted delivery is auditable and bounded. | `git_webhook_deliveries` records provider, event, action, outcome, ticket, PR identity, event time and a SHA-256 of the body, but not the body; duplicate deliveries add no row and retention/pruning is D8. |

## Security and reliability requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Verification happens before JSON parsing and uses constant-time comparison; the body is capped at 1 MiB. | A 1 MiB+ body returns 413 before parsing; invalid signatures never reach JSON parsing or the database; comparisons use `crypto.timingSafeEqual`. |
| NFR2 | Replay and out-of-order events cannot regress state. | A delivery id is idempotent; an event older than the last applied event for the same review is ignored unless it is a terminal merge/close with a newer timestamp. Static-secret replay is documented as residual risk and does not bypass the repository binding. |
| NFR3 | The webhook path does no provider I/O and fails closed. | No outbound request is made while handling an event; a missing/undecryptable secret returns 401 and writes nothing; a database failure returns 500 for provider retry. |
| NFR4 | Secrets are never exposed. | Secrets are absent from logs, metrics, error responses and the delivery table; the rotate response is the only plaintext copy. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | GitHub, Forgejo/Gitea and GitLab all send a stable delivery id and an event timestamp for these hooks. | Fall back to the raw-body hash and receive time; duplicate protection is weaker and is documented in `02`. | Provider payload fixtures and unit tests. |
| A2 | The connected `repo_url` plus provider identity yields the same `owner/repo` (GitHub/Forgejo) or `path_with_namespace` (GitLab) that the payload names. | Events are ignored rather than applied to the wrong project; `02` lists the normalization. | Provider URL and payload tests. |
| A3 | `fg-32` owns fix-loop policy and `review_state`; a webhook must not write those columns directly. | A direct write would race the fix queue; the design instead calls the services in `02`. | `FixDispatchService.assertCanCreate` and `FixRequestService.createOrEnsure`. |
| A4 | `fg-36` owns merge lifecycle, status transitions and post-merge verification. | A webhook that changed ticket status would conflict with the merge queue; this ticket only records `pr_state` and notifies. | `fg-36` requirements. |
| A5 | A per-repository secret is acceptable for phase 1; GitHub App-level webhooks are not required for the pilot. | GitHub App installations need an app secret; that remains D1. | Decisions table. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Database | Add `project_repos.webhook_secret_encrypted`/timestamp and `git_webhook_deliveries` with a rollback. | `02` → data model; migration tests. |
| API | Add owner/super-admin secret routes and an unauthenticated, signature-verified receiver. | `03` verification matrix. |
| Backend | Provider verification/normalization, delivery service and fix handoff. | `02` → design. |
| Frontend | Webhook URL/secret setup and delivery status are **not** in phase 1 (D2). | `00` deferred register. |
| Agent | None. | n/a |
| Permissions | Secret generation/rotation is owner/super-admin only; the receiver has no JWT. | `fg-62` read rule and `gitController.requireProjectAccess`. |
| Rollback | Disable the receiver with `GIT_WEBHOOKS_ENABLED=false`; migration rollback drops only the new table/columns. | `03` runbook / migration rollback. |

## Readiness gate (before implementation)

- [x] Problem and root cause are understood; the event flow is mapped in `02`
- [x] Every requirement above has a testable acceptance statement
- [x] Assumptions are listed with a validation path
- [x] Failure modes, security considerations and change impact are recorded
- [x] Verification commands and test layers are identified in `03`
- [x] The API, database, auth, migration and agent-boundary impact is explicit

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

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Auto-dispatch a fix on a human changes-requested review | yes through `fix_loop_mode` / never / auto only | Yes through `FixDispatchService`; `off` stays off and `manual`/`auto` may dispatch | Proposed 2026-11-29: mode-gated handoff |
| 2 | Merge behaviour | record `pr_state` + notify / auto-complete ticket | Record and notify; `fg-36` owns status/phase changes | Proposed 2026-11-29: record only |
| 3 | Secret provisioning | generate on connect / dedicated rotate endpoint / env secret | Dedicated owner/super-admin rotate endpoint, returned once | Proposed 2026-11-29: dedicated endpoint |
| 4 | Provider scope | Forgejo/Gitea first / all three review providers | All three review-capable providers behind one receiver | Proposed 2026-11-29: all three |
| 5 | GitHub App webhooks | include now / defer | Defer to D1; per-repo secrets cover the pilot | Proposed 2026-11-29: defer |
