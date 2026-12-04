# 03 — Implementation (fg-80)

## Plan

1. **Measure the card** — a helper reads the deliveries section rect; a zero-size
   or unmeasurable element counts as on-screen.
2. **Buffer the badge state** — an off-screen poll records unique new ids and a
   bounded count instead of prepending.
3. **Apply on demand** — the badge reloads the newest page, sets `hasMore` and
   clears only on success; filter/reload paths also clear the badge.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/components/WebhookSettingsCard.vue` | MODIFY | Visibility check, pending-new state, badge, apply action and styles. |
| `frontend/src/__tests__/webhookSettings.test.ts` | MODIFY | FR1–FR3/NFR1 tests for on-screen, off-screen, dedupe, apply and reset. |
| `planning/fg-80-webhook-delivery-offscreen-badge/*` | CREATE | This suite. |

Lane size: **2 code files / 495 changed lines**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend | `webhookSettings.test.ts` | on-screen poll prepends and shows no badge | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |
| FR2 | Frontend | same | off-screen poll keeps rows, dedupes, counts unique new ids | same |
| FR3 | Frontend | same | apply reloads newest page and sets hasMore; two-poll >10; filter/Retry reset | same |
| NFR1 | Frontend | same | zero rect visible; count caps at 99; failed apply keeps the badge; apply works with Live off | same |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of visibility fallback, dedupe, apply and reset paths. | — | — |
| 1 | independent reviewer | B1: apply only fetched one newest page but cleared a count that can span many polls, so rows between the new page and the old cursor were unreachable; the cap test only covered a failed apply. Non-blocking: Retry did not clear the badge, apply did not clear the delivery error, the empty state contradicted a pending badge, no apply-with-Live-off/off-screen-refresh tests, risk was low, and the 00 said the badge was kept in view. | Apply reloads the newest page and sets `hasMore`, so Load more reaches older rows; a two-poll >10 test covers it. A successful first-page reload clears the badge/error; the empty state is hidden while pending; added apply-with-Live-off and off-screen-refresh tests; risk medium; wording corrected and this round recorded. | passed at `c8bf8640`; the 495-line lane (127 production, 368 tests) was accepted |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `c323bbea` | Frontend 72 files / 686 tests (card 39); typecheck and build clean; lint 0 errors | Off-screen polls keep rows in place and show a bounded badge; applying it merges the newest page and clears it; filter/reload paths reset; zero-rect fallback, dedupe and failed apply covered. |
| 2026-12-03 | `afb76fb4` | Frontend 72 files / 687 tests (card 40); typecheck clean; lint 0 errors | Shared newest-page fetch keeps the fg-71 liveness contract: a poll that resolves after Live is switched off is discarded, while an explicit badge apply still refreshes. |
| 2026-12-03 | `0bab6b73` | Frontend 72 files / 690 tests (card 43); typecheck/build clean; lint 0 errors | Review fix: apply reloads the newest page, sets `hasMore` and clears only on success; Retry/error reset, empty-state suppression and the two-poll >10, Live-off and off-screen-refresh cases are covered. |
| 2026-12-03 | `f2551d64` | Jenkins PR-384; frontend 72 files / 690 tests (card 43); typecheck/build/lint clean | Merged as #384 (head `69f697ba`); closes `fg-71` D2. D1 (IntersectionObserver) and D2 (serialize apply/poll) remain deferred. |
