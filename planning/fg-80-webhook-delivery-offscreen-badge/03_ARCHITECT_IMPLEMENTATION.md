# 03 — Implementation (fg-80)

## Plan

1. **Measure the card** — a helper reads the deliveries section rect; a zero-size
   or unmeasurable element counts as on-screen.
2. **Buffer the badge state** — an off-screen poll records unique new ids and a
   bounded count instead of prepending.
3. **Apply on demand** — the badge fetches the newest page and merges it, then
   clears; filter/reload paths also clear the badge.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/components/WebhookSettingsCard.vue` | MODIFY | Visibility check, pending-new state, badge, apply action and styles. |
| `frontend/src/__tests__/webhookSettings.test.ts` | MODIFY | FR1–FR3/NFR1 tests for on-screen, off-screen, dedupe, apply and reset. |
| `planning/fg-80-webhook-delivery-offscreen-badge/*` | CREATE | This suite. |

Lane size: **2 code files**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend | `webhookSettings.test.ts` | on-screen poll prepends and shows no badge | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |
| FR2 | Frontend | same | off-screen poll keeps rows, dedupes, counts unique new ids | same |
| FR3 | Frontend | same | badge apply merges and clears; filter reset clears | same |
| NFR1 | Frontend | same | zero rect is visible; count caps at 99; failed apply keeps the badge | same |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of visibility fallback, dedupe, apply and reset paths. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `c323bbea` | Frontend 72 files / 686 tests (card 39); typecheck and build clean; lint 0 errors | Off-screen polls keep rows in place and show a bounded badge; applying it merges the newest page and clears it; filter/reload paths reset; zero-rect fallback, dedupe and failed apply covered. |
| 2026-12-03 | `afb76fb4` | Frontend 72 files / 687 tests (card 40); typecheck clean; lint 0 errors | Shared newest-page fetch keeps the fg-71 liveness contract: a poll that resolves after Live is switched off is discarded, while an explicit badge apply still refreshes. |
