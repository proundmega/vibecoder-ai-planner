# 03 — Implementation (fg-81)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Parse integers strictly** — replace `parseInt` in `validateEnv` with a
   trimmed `^\d+$` check and decimal normalization — verify: unit tests.
2. **Keep the empty/default path** — blank or whitespace-only values use the
   configured default — verify: unit test.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/utils/envValidation.js` | MODIFY | Strict digit parsing and normalization for `type: 'int'`. |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | Bad forms across every int key, normalization, whitespace default. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#383)`. |
| `planning/DONE/fg-79-retention-alert-env/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 points at fg-81 as `in review`. |
| `planning/fg-81-strict-int-env/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `envValidation.test.js` | every int key rejects `3abc`/`3.5`/`+3`/`-3`; `' 008080 '` normalizes to `8080` | `cd backend && npx jest src/__tests__/envValidation.test.js --runInBand` |
| NFR1 | Backend unit | `envValidation.test.js` | whitespace-only uses the default; existing valid/default/negative tests unchanged | same |

Name tests with the requirement ID (`FR1`) so evidence can be mapped. Run
`node planning/check-planning.js`, `node planning/check-templates.js` plus the
matrix commands.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of strict forms, normalization and the default path. | — | — |
| 1 | harness/reviewer | Branch hygiene: an unrelated in-progress merge-queue retry change from the shared checkout was swept into the feature commit. | Restored those paths to master (`133a4901`); the PR now only touches the strict integer env parsing and its suite. | `133a4901` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `b91b00ac` | Backend 199 suites / 2805 tests; env validation 27/27; lint 0 errors | Strict digit parsing for every `type: 'int'` variable: trailing text, decimals and signs are rejected, digits are trimmed/normalized, and whitespace-only values fall back to the default. |
| 2026-12-03 | `133a4901` | Backend 199 suites / 2805 tests; env validation 27/27; lint 0 errors | Branch cleanup: restored the unrelated merge-queue retry files to master; no behavior change to the strict integer env parsing. |
| 2026-12-03 | `3136ad81` | Merged; final head `5334f19a` (backend 199/2805; env 27/27; lint 0) | Merged as #383; closes fg-79 D2. |
