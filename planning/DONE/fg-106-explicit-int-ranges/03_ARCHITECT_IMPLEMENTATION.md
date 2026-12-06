# 03 — Implementation (fg-106)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Bound every key** — add `min`/`max` to the eleven remaining int entries and
   add `MERGE_VERIFY_INTERVAL_SECONDS` — verify: table test.
2. **Retire the ceiling** — remove the global safe-integer branch and assert the
   invariant — verify: unit test.
3. **Update the docs** — header/note and rows — verify: file review.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/utils/envValidation.js` | MODIFY | Eleven ranges, the merge-verify interval, no global ceiling. |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | Range table, invariant test, rewritten global-ceiling cases. |
| `.env.example`, `README.md` | MODIFY | Per-key ranges and the retired global note. |
| `planning/DONE/fg-101-env-int-bounds-rest/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-106. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#436)`. |
| `planning/fg-106-explicit-int-ranges/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `envValidation.test.js` | defaults, boundaries and both sides for the eleven keys | `cd backend && npx jest src/__tests__/envValidation.test.js --runInBand` |
| FR2 | Backend unit | `envValidation.test.js` | every int entry has `min`/`max`; global ceiling cases rewritten | same |
| FR3 | Docs | `.env.example`, `README.md` | ranges and retired ceiling documented | manual review |
| NFR1 | Backend unit | `envValidation.test.js` | existing keys and the zero-or-range interval unchanged | same |

Name tests with the requirement ID (`FG-106 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of every default/boundary, the invariant and the retired ceiling. | — | — |
| 1 | independent reviewer | Non-blocking: `0` was accepted for four keys whose consumers use `parseInt(...) || default` (so it actually meant the default); `integerBoundsError` had unreachable min-only/max-only branches; historical fg-86/fg-91 notes still said the ceiling was the fallback; the closeout was still needed. | Changed the four keys to `min: 1` and documented why, simplified the helper, annotated the historical notes, and this closeout records the merge. | approved; merged as #436 |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-06 | `44ca02f2` | Backend 201 suites / 2861 tests; env validation 38/38; lint 0 errors | Bounds the eleven remaining int keys, retires the global ceiling and enforces the every-int-entry-has-min/max invariant; boundaries and zero padding pass and the existing keys are unchanged. |
| 2026-12-06 | `39166fc5` | Merged master 201 suites / 2861 tests (PR head `c32dc36e`: 201/2861); env validation 38/38; lint 0 errors | Merged as #436; closes fg-101 D1. The closeout changes the four `parseInt(...) || default` keys to `min: 1` and simplifies the helper; the count is unchanged. |
| 2026-12-06 | `01f4609b` | Merged master 201 suites / 2867 tests | Closeout merge (#438) after #428 and #440; the #436 row stays pinned at `39166fc5`. |
| 2026-12-06 | `62a6334c` | Merged master 201 suites / 2869 tests | Latest merged-master snapshot after #439; the earlier rows stay pinned at their SHAs. |
