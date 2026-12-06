# 03 — Implementation (fg-100)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Wait for the poll** — expose a completion promise for the single in-flight
   poll and await it before the apply reload — verify: unit test.
2. **Block new polls** — skip a poll start while an apply is in flight — verify:
   unit test.
3. **Keep the rest** — badge counting, failure and filter paths unchanged —
   verify: existing `fg-80` tests.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/components/WebhookSettingsCard.vue` | MODIFY | Poll completion promise, apply guard and awaited serialization. |
| `frontend/src/__tests__/webhookSettings.test.ts` | MODIFY | Held-poll regression test for the apply click. |
| `planning/DONE/fg-80-webhook-delivery-offscreen-badge/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 points at fg-100. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#417)`. |
| `planning/fg-100-badge-apply-serialized/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `webhookSettings.test.ts` | apply waits for a held poll; no reload until it settles; newer row survives | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |
| NFR1 | Frontend unit | `webhookSettings.test.ts` | existing badge/apply/retry/filter tests | same |

Name tests with the requirement ID (`FG-100 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js`, `node planning/check-templates.js`,
`npm run typecheck` and `npm run lint` in `frontend/`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of both request orders and the held-poll case. | — | — |
| 1 | independent reviewer | Non-blocking: the closeout was still needed (move the suite, set `done`, flip fg-80 D2, update the index, record this round). | Applied in the closeout; Results records the feature and merge SHAs. | approved; merged as #417 |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `2ac1ab10` | Frontend 72 files / 693 tests; typecheck clean; lint 0 errors | The apply waits for a held poll (no reload until it settles) and new polls are skipped during the apply; the poll row survives and the badge clears. Existing badge/failure/filter/retry behavior is unchanged. |
| 2026-12-06 | `4c0ab672` | Merged; feature `2ac1ab10`, final head `87d9422d` (frontend 72 files / 693 tests; typecheck clean; lint 0) | Merged as #417; closes fg-80 D2. |
