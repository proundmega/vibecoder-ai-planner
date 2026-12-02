# 03 — Implementation (fg-64)

> Lightweight suite: use with the lightweight `00`; requirements live there.

## Plan

Two slices keep the lane under the 8-file / 400-line review budget.

- **Slice A (this PR, #334):** capability flag, `getWebhookInfo`, the read-only
  card (state, receiver URL, creation time, read errors, stale-read guard), the
  view placement, and the read API/component tests.
- **Slice B (stacked PR):** `rotateWebhookSecret`, the one-time reveal with
  copy, clearing on provider change/unmount, the rotate-failure retry state and
  the race guard; its tests.

## Lane accounting

| Slice | Files | Changed lines | Budget |
|---|---|---|---|
| A | 6 (git.ts, card, view, three test files) | 378 | ≤ 8 files / 400 lines |
| B | 4 (git.ts, card, `webhookSettings.test.ts`, `git.test.js`) | 277 | ≤ 8 files / 400 lines |

Planning documents are the only exemption.

## Per-file changes

| File | Action | Slice | Change |
|---|---|---|---|
| `frontend/src/api/git.ts` | MODIFY | A | `supportsWebhooks`; `GitWebhookInfo`, `getWebhookInfo`, normalizer. |
| `frontend/src/components/WebhookSettingsCard.vue` | CREATE | A | Read-only webhook state, URL/date, inline read error, stale-read guard. |
| `frontend/src/views/GitConnections.vue` | MODIFY | A | Capability-gated placement. |
| `frontend/src/__tests__/webhookSettings.test.ts` | CREATE | A | 6 read cases; slice B adds rotate/copy cases. |
| `frontend/src/__tests__/git.test.js` | MODIFY | A | Read URL/normalization; slice B adds rotate cases. |
| `frontend/src/__tests__/gitConnections.test.ts` | MODIFY | A | Card present for a webhook provider, absent for local/non-owners. |
| `frontend/src/api/git.ts` | MODIFY | B | `rotateWebhookSecret`, `GitWebhookSecret`. |
| `frontend/src/components/WebhookSettingsCard.vue` | MODIFY | B | Rotate, one-time secret, copy, clearing, retryable error. |
| `planning/fg-64-webhook-settings-ui/*` | CREATE/MODIFY | A/B | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `webhookSettings.test.ts` | configured URL/date, not configured, null receiver URL | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |
| FR2 | Frontend unit (slice B) | `webhookSettings.test.ts` | rotate shows the one-time secret; copy writes the clipboard; provider change/unmount clears it | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |
| FR3 | Frontend unit | `webhookSettings.test.ts`, `gitConnections.test.ts` | read failure inline; card absent for `local` and non-owners; rotate failure keeps the URL/action (slice B) | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts src/__tests__/gitConnections.test.ts` |
| NFR1 | Frontend unit (slice B) | `webhookSettings.test.ts` | no storage write contains the secret; the DOM loses it after clearing | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |
| NFR2 | Frontend unit | `gitConnections.test.ts` | the existing non-owner notice still renders and the card is absent | `cd frontend && npx vitest run src/__tests__/gitConnections.test.ts` |

Name tests with the requirement ID (`FR1`) so `fg-51` can map the evidence.

## Verification commands

```bash
node planning/check-planning.js
cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts src/__tests__/git.test.js src/__tests__/gitConnections.test.ts
cd frontend && npm test -- --run
cd frontend && npm run lint && npm run typecheck && npm run build
cd frontend && npx vitest run src/__tests__/api-contract.test.ts
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None. Self-check: read states, gating, error paths, stale-read ordering. | — | — |
| 1 | independent reviewer | (1) the single PR was 6 files / 672 lines, over the 400-line budget with no recorded exception; (2) a rotate failure hid the receiver URL and Rotate action, so the user could not retry, and the test only asserted the badge; (3) the PR conflicts with #337/#340 in the planning indexes. | (1) split into A (read-only card, 6 files / 378 lines) and B (rotate/copy, ~300 lines); (2) slice B renders the error independently of the info body and asserts the URL and Rotate action remain; (3) landing order #337 → #340 → #334, then rebase and order the rows fg-64, fg-65, fg-66; the row order is prepared here. Also unchecked "Plan merged", answered the rotation decision with "immediate reveal", linked D1 to `fg-65`, and guarded the rotate `finally` with the request sequence (slice B). | complete (A+B shipped in #334/#342) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-02 | `57119358` | Frontend 72 files / 645 tests; contract 40; typecheck and build clean; lint 0 errors | Slice A: FR1/FR3 read states, null-URL note, inline read error, empty-read error, stale-read ordering and provider gating pass; rotate/copy rows are slice B. |
| 2026-12-02 | `d2732279` | Frontend 72 files / 653 tests; contract 40; typecheck and build clean; lint 0 errors | Slice B: FR2 one-time rotate + copy, clipboard fallback, provider-change/unmount clearing, FR3 rotate failure with the URL and Rotate action still visible, NFR1 no storage write and the request-sequence guard. |
| 2026-12-02 | `62b2f4ea`, `81111a55` | Slice A 72/645, slice B 72/653; contract 40; typecheck/build clean; lint 0 errors | Merged as #334 (read-only card) and #342 (rotate/copy); the suite closes with D1 pointing at `fg-65` for the delivery viewer. |
