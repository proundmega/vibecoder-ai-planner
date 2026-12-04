# 03 — Implementation (fg-86)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Cap the value** — after stripping zeros, compare the digit string with
   `String(Number.MAX_SAFE_INTEGER)` and reject when longer or lexicographically
   greater — verify: unit tests.
2. **Document it** — name the cap in the global `.env.example` note, the
   retention comments and the README env table — verify: file review.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/utils/envValidation.js` | MODIFY | Textual safe-integer cap for `type: 'int'`. |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | Boundary, MAX+1, long value, zero-padded MAX. |
| `.env.example` | MODIFY | Global and retention integer comments name the safe bound. |
| `README.md` | MODIFY | Global integer validation note under the env table. |
| `planning/DONE/fg-83-large-int-env/00_ARCHITECT_CHECKLIST.md` | MODIFY | Relationship note, D1 pointer and a decisions line that reflects fg-86. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#395)`. |
| `planning/fg-86-int-env-cap/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `envValidation.test.js` | MAX valid; MAX+1 and 30-digit invalid; zero-padded MAX normalizes | `cd backend && npx jest src/__tests__/envValidation.test.js --runInBand` |
| FR2 | Docs | `.env.example` | comment names the cap | manual review |
| NFR1 | Backend unit | `envValidation.test.js` | strict digits, defaults and zero stripping unchanged below the cap | same |

Name tests with the requirement ID (`FR1`) so evidence can be mapped. Run
`node planning/check-planning.js`, `node planning/check-templates.js` plus the
matrix commands.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the boundary, MAX+1 and zero padding. | — | — |
| 1 | independent reviewer | Non-blocking: the fg-83 decisions line still said the max was pending; the cap was documented only in the retention block; the review record had only round 0. | Updated the fg-83 wording, added the global integer note to `.env.example` and the README, and recorded this round. | approved in `cf9652a3` (Jenkins `PR-395/2` pass) |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `5720210e` | Backend 199 suites / 2824 tests; env validation 30/30; lint 0 errors | Rejects integer env values above `Number.MAX_SAFE_INTEGER` with a textual comparison; the boundary and zero-padded boundary pass, and the existing strict/default normalization is unchanged. |
| 2026-12-04 | `fb2f50e5` | Merged; feature head `cf9652a3` (backend 199/2824; env 30/30; lint 0) | Merged as #395; closes fg-83 D1. |
