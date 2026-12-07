# 03 — Implementation (fg-116)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Hide the duplicate action** — add `!rotating` to the warning action's
   `v-if` and drop its now-dead pending label — verify: component tests.
2. **Cover both entry points** — start a pending rotation from the warning
   action and from the main button — verify: two `FG-116 FR1` tests.
3. **Link the deferred item** — point `fg-107` D1 here and index the suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/components/WebhookSettingsCard.vue` | MODIFY | Hide `webhook-rotate-unusable` while `rotating`; remove its dead pending label. |
| `frontend/src/__tests__/webhookSettings.test.ts` | MODIFY | Warning- and main-initiated pending tests. |
| `planning/DONE/fg-107-warning-actions/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-116. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#455)`, then `Merged (#455, d9eadc68)`. |
| `planning/DONE/fg-116-hide-pending-rotate/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `webhookSettings.test.ts` | pending from warning hides it; pending from main hides it | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |
| FR2 | Frontend unit | `webhookSettings.test.ts` | idle warning visibility and rotate-from-warning | same |
| NFR1 | Frontend | full suite + typecheck | no other component behavior changed | `cd frontend && npm test -- --run && npm run typecheck` |

Name tests with the requirement ID (`FG-116 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of both entry points and the idle warning path. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-06 | `62159e19` | Frontend 72 files / 700 tests; targeted 51/51; typecheck 0; lint 0 errors | Hides the warning action while either entry point rotates; the main button stays visible/disabled with `Rotating…`; idle warning visibility and rotate-once behavior are unchanged. |
| 2026-12-06 | `d9eadc68` | Merged #455 (head `ac3f2f96`); frontend 72 files / 700 tests; targeted 51/51; typecheck 0; lint 0 errors | Merged; closes fg-107 D1. |
