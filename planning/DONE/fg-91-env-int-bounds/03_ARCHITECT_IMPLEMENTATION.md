# 03 — Implementation (fg-91)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Bound the value** — give int entries optional `min`/`max`, compare the
   normalized digit string textually, and report the range in `expected` —
   verify: unit tests.
2. **Declare the bounds** — annotate the documented git webhook/merge integer
   keys and add the four merge keys to the validated set — verify: unit tests.
3. **Document the behavior** — say that out-of-range values fail startup while
   the service clamps remain as defense-in-depth — verify: file review.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/utils/envValidation.js` | MODIFY | `min`/`max` metadata, textual range check, bounded keys (including `PORT`). |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | Boundary/out-of-range, defaults and poll-var cases. |
| `.env.example` | MODIFY | Global and per-key comments name the startup rejection. |
| `README.md` | MODIFY | Scoped integer note, secret-grace range and the PORT range. |
| `planning/DONE/fg-81-strict-int-env/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-91. |
| `planning/DONE/fg-86-int-env-cap/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-91. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#405)`. |
| `planning/fg-91-env-int-bounds/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `envValidation.test.js` | inclusive bounds valid; below/above invalid with the range text; zero-padded boundary normalizes | `cd backend && npx jest src/__tests__/envValidation.test.js --runInBand` |
| FR2 | Backend unit | `envValidation.test.js` | defaults, both boundaries and both sides for every bounded key; poll vars reject `3abc` | same |
| FR3 | Docs | `.env.example`, `README.md` | startup rejection documented | manual review |
| NFR1 | Backend unit | `envValidation.test.js` | digits, defaults, zero stripping, safe cap and unbounded keys unchanged | same |

Name tests with the requirement ID (`FR1`) so evidence can be mapped. Run
`node planning/check-planning.js`, `node planning/check-templates.js` plus the
matrix commands.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the inclusive boundaries, the huge-value path and the unbounded fallback. | — | — |
| 1 | independent reviewer | Blocking: `PORT` bounds were claimed in FR2 but not declared or tested; the global notes overstated coverage of the ranges deferred to D1. | Added `min: 1, max: 65535` and a PORT row to the existing table test (count stays 33); narrowed both notes to the enforced webhook/merge ranges and documented the PORT range. | approved at `df8ff5df` (Jenkins `PR-405/2` pass) |
| 2 | independent reviewer | Non-blocking: the README enforced-range list omitted PORT; the suite still cited the pre-rebase commit; the README first sentence was broader than the validator; round 1 still said pending re-review. | Added PORT to the list, cited `9c903374`, scoped the sentence to validated settings, and recorded the approval. | approved; merged as #405 |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `9c903374` | Backend 200 suites / 2838 tests; env validation 33/33; lint 0 errors | Adds inclusive per-key `min`/`max` to the validator and rejects out-of-range documented values at startup with a range message; boundaries and zero-padded boundaries pass, and unbounded keys keep the safe-integer ceiling. |
| 2026-12-05 | `26355709` | Merged; feature `9c903374`, final head `df8ff5df` (backend 200/2838; env 33/33; lint 0) | Merged as #405; closes fg-81 D1 and fg-86 D1. |
