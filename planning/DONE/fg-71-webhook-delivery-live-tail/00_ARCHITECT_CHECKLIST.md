---
id: "fg-71"
title: "Webhook Delivery Live Tail"
status: done
priority: "P2"
effort: "Small"
scope: "Frontend"
created: "2026-12-02"
updated: "2026-12-02"
pr: 362
branch: "feat/fg-71-delivery-live-tail"
depends_on: ["fg-65", "fg-70"]
---

# 00 — Webhook Delivery Live Tail (fg-71)

> Lightweight suite: a small, single-layer change with no API/DB contract,
> auth/permission, migration, or agent-boundary change.

## Why this ticket exists

`fg-70` completed the delivery filters but deferred the live tail (`fg-70`
D1, from `fg-65` D2). An owner watching a review still refreshes the card to
see a new delivery. This ticket adds an opt-in “Live” toggle that polls the
newest page and prepends unseen rows, without changing the API.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A Live toggle polls the newest delivery page every 10s with the active filters, prepends only unseen rows and ignores duplicates. | After the interval the client is called with `limit: 10`, no cursor and the filters; a new row appears once even across two ticks. |
| FR2 | Polling stops on toggle off, provider change and unmount; a failed poll is silent and keeps the visible rows. | Timers are cleared (no further calls); a rejected poll leaves the list unchanged and raises no error UI. |
| NFR1 | At most one poll is in flight; a poll never changes `hasMore` and reads audit fields only. | A second tick while pending does not call the API; `hasMore` is unchanged after a poll. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | A 10s poll is an acceptable load for an owner-open settings card. | Need a longer interval or server push. | Interval is a single constant; polling is opt-in. |
| A2 | The newest page (≤10 rows) is enough to catch new deliveries between ticks. | Bursts >10 between ticks could hide rows until a manual reload. | The next page load still fetches the full history. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Frontend only | Card toggle, interval lifecycle and merge logic | `WebhookSettingsCard.vue` and its tests |
| API, DB, permissions, jobs | n/a — no contract change | `fg-70` filters are reused as-is |
| Rollback | revert the card change | git revert |

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood
- [x] Every requirement above has a testable acceptance statement
- [x] Assumptions are listed (or explicitly none) with a validation path
- [x] The verification command/test is identified
- [x] No API, database, auth, migration or agent-boundary change is involved

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #362 (with the implementation) | ☑ |
| Implementation completed | `ed3f78b9` (#362; feature `aec1a157`, race fix `5c911692`) | ☑ |
| Verification results | `03` → Results (frontend 72/681) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Server-sent events / WebSocket push instead of polling | self | Performance | follow-up | open |
| D2 | A “new deliveries” badge instead of automatic prepend when the card is off-screen | self | UX | fg-80 | done (fg-80 #384, `f2551d64`) |

## Decisions needed from the user

*No decisions require user input; polling is opt-in and follows the existing
card patterns.*

## Completion gate

- [x] Every requirement is met
- [x] `03` Results has a dated, non-placeholder row
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial`
      traceability gaps
- [x] `status` is `done` only after the implementation PR is merged, and `pr` is set
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file

## Notes

Live tail closes `fg-70` D1; the API is unchanged because the filters already
support reading the newest page with no cursor.
