---
id: "fg-80"
title: "Webhook Delivery Off-Screen Badge"
status: in_review
priority: "P2"
effort: "Small"
scope: "Frontend"
template: light
risk: "medium"
created: "2026-12-03"
updated: "2026-12-03"
pr: 384
branch: "feat/fg-80-offscreen-badge"
depends_on: ["fg-71"]
---

# 00 — Webhook Delivery Off-Screen Badge (fg-80)

> Light suite: one Vue card and its tests; no API, DB, auth, migration or
> agent-boundary change.

## Why this ticket exists

`fg-71` made the live tail prepend new deliveries even when the owner has
scrolled the deliveries card out of view. Rows can shift under them, and they
cannot tell whether anything arrived. This ticket shows a “new deliveries”
badge on the card instead of silently mutating the off-screen list (`fg-71`
D2); the badge is visible when the owner scrolls back to the card.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | While the deliveries section is on-screen, a live poll keeps prepending unseen rows and shows no badge. | With a measured on-screen rect, a poll adds the new row once and `webhook-new-deliveries` is absent. |
| FR2 | While the section is off-screen, a poll does not prepend; it records each unique new delivery and shows a “N new deliveries” badge. Repeats across polls do not increase the count. | Two polls returning the same new row leave the list unchanged and the badge at one; a second unique row makes it two. |
| FR3 | Applying the badge reloads the newest page with the active filters, sets `hasMore` from it and clears the badge only on success; older unseen rows stay reachable through Load more. A filter change or successful reload also clears it. | Two off-screen polls totalling 20 show a 20 badge; apply shows the newest 10 with Load more, and the next page reaches the older rows; a filter change leaves no stale badge. |
| NFR1 | An unmeasurable/zero-size section behaves as on-screen; the badge count is capped at 99 and a failed apply keeps the list and badge. | The existing jsdom tests still prepend (zero rect); a 100th unique id keeps the label at `99+`; a rejected apply keeps the badge and shows the delivery error. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | A per-poll `getBoundingClientRect()` read is cheap enough at 10s. | A layout read every tick could be avoided with an observer. | One card, opt-in polling; D1 records the observer option. |
| A2 | Reloading the newest page on apply is enough because Load more can reach older unseen rows. | Rows older than the newest page would be skipped. | Apply resets the paging cursor to the newest page; a two-poll >10 test reaches the older rows through Load more. |

## Change impact

`n/a` — frontend-only card behaviour and tests. No API, DB schema, auth,
permission, migration, job or deployment change. Risk is `medium` because the
off-screen poll path changes behaviour, but it stays one frontend layer.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed (or explicitly none) with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | This PR (plan and implementation together) | ☐ |
| Implementation completed | `c323bbea`, liveness fix `afb76fb4`, apply fix `0bab6b73` (#384, pending merge) | ☑ |
| Verification results | `03` → Results (frontend 72/690; card 43; typecheck/build/lint clean) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Use an IntersectionObserver instead of reading the rect on each poll | self | Performance | follow-up | open |
| D2 | Serialize a badge apply with a live poll so the apply response cannot overwrite a newer row for one tick | fg-80 review | Reliability | follow-up | open |

## Decisions needed from the user

*None.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
