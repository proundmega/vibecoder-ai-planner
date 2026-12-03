# 03 — Implementation (fg-71)

> Lightweight suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Filter helper + live state** — extract the active filter object, add
   `liveEnabled`, the timer and an in-flight guard — verify: typecheck.
2. **Toggle + poll** — start/stop the interval, merge unseen newest rows,
   stop on provider change/unmount — verify: card tests.
3. **Paging/error coexistence** — a poll never touches `hasMore` or the
   deliveries error — verify: card tests.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/components/WebhookSettingsCard.vue` | MODIFY | Live toggle, 10s poll, merge, lifecycle stops, styles. |
| `frontend/src/__tests__/webhookSettings.test.ts` | MODIFY | Fake-timer coverage for the poll, filters, stop paths and failure. |
| `planning/fg-71-webhook-delivery-live-tail/*` | CREATE | This suite. |

Lane size: **2 code files / 347 changed lines** (card + card tests); planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend | `webhookSettings.test.ts` | poll uses limit 10/filters, prepends a new row once and ignores duplicates | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |
| FR2 | Frontend | `webhookSettings.test.ts` | toggle off, provider change and unmount clear the timer; a rejected poll keeps the rows and shows no error | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |
| NFR1 | Frontend | `webhookSettings.test.ts` | one in-flight poll; `hasMore` unchanged after a poll | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |

Name tests with the requirement ID (`FR1`) so `fg-51` can map the evidence.

## Verification commands

```bash
node planning/check-planning.js
cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts
cd frontend && npm test -- --run
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None. Self-check: timer lifecycle, duplicate merge, filter reuse, failure path. | — | — |
| 1 | independent reviewer (pre-merge) | (1) a poll that started before a filter change could prepend rows for the old filter; (2) a quick off/on toggle reset `liveInFlight` and allowed two polls in flight. | (1) capture `deliverySeq` at poll start and require it unchanged after the await; (2) `stopLive` leaves the in-flight flag to the request’s `finally`. Also refresh already-listed rows from a poll (non-blocking note). Two race tests + one refresh test. | fixed in this PR |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-02 | `aec1a157` | Frontend 72 files / 681 tests; typecheck/build clean; lint 0 errors | Live toggle polls the newest page with the filters, prepends unseen rows once, stops on toggle off/provider change/unmount, keeps rows on a failed poll and never changes `hasMore`. |
| 2026-12-02 | `5c911692` | Frontend 72 files / 681 tests (card 34); typecheck/build clean; lint 0 errors | Poll race fixes: a filter change invalidates an in-flight poll via `deliverySeq`, `liveInFlight` survives an off/on toggle, and a poll refreshes an already-listed row’s outcome. |
| 2026-12-02 | `ed3f78b9` | Frontend 72 files / 681 tests; typecheck/build clean; lint 0 errors | Merged as #362 (feature `aec1a157`, race fix `5c911692`). Live tail closes `fg-70` D1; the suite closes with D1/D2 (push transport, off-screen badge) deferred. |
