# 03 — Implementation (fg-83)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Strip zeros textually** — replace `String(Number(trimmed))` with a
   leading-zero strip that never converts through `Number` — verify: unit test.
2. **Lock the long-value case** — a 30-digit string survives normalization
   exactly — verify: unit test.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/utils/envValidation.js` | MODIFY | Textual leading-zero normalization for `type: 'int'`. |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | Long digit string, `'0000'`, whitespace-padded zeros. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#389)`. |
| `planning/fg-81-strict-int-env/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 (max policy) points at fg-83. |
| `planning/fg-83-large-int-env/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `envValidation.test.js` | 30-digit value preserved; `'0000'` → `'0'`; `' 0008080 '` → `'8080'` | `cd backend && npx jest src/__tests__/envValidation.test.js --runInBand` |
| NFR1 | Backend unit | `envValidation.test.js` | existing strict/default/normalization tests unchanged | same |

Name tests with the requirement ID (`FR1`) so evidence can be mapped. Run
`node planning/check-planning.js`, `node planning/check-templates.js` plus the
matrix commands.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of zero stripping, single zero and long digits. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `fd876f28` | Backend 199 suites / 2812 tests; env validation 29/29; lint 0 errors | Textual leading-zero stripping preserves a 30-digit value and keeps `0`; ordinary normalization and the default path are unchanged. |
| 2026-12-03 | `12a2e43b` | Merged; final head `96b03a7a` (backend 199/2812; env 29/29; lint 0) | Merged as #389; closes fg-81 D2. |
