# 03 — Implementation (fg-101)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Add the unconditional bounds** — annotate the four `min`/`max` keys and
   join them to the validated set — verify: unit tests.
2. **Support the zero-or-range key** — allow `0` and enforce `10–3600` otherwise
   — verify: unit tests.
3. **Document it** — name the startup rejection in the comments and the README
   list — verify: file review.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/utils/envValidation.js` | MODIFY | New bounded keys and the `0 or range` branch. |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | Table rows for the new keys and the zero-or-range cases. |
| `.env.example` | MODIFY | Comments name the enforced ranges, including the lease. |
| `README.md` | MODIFY | Enforced-range list includes the new keys. |
| `planning/DONE/fg-91-env-int-bounds/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-101. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#422)`. |
| `planning/fg-101-env-int-bounds-rest/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `envValidation.test.js` | defaults, both boundaries and both sides for the four keys | `cd backend && npx jest src/__tests__/envValidation.test.js --runInBand` |
| FR2 | Backend unit | `envValidation.test.js` | `0`/`10`/`3600` pass; `9`/`3601` fail with the zero-or-range message | same |
| FR3 | Docs | `.env.example`, `README.md` | startup rejection documented | manual review |
| NFR1 | Backend unit | `envValidation.test.js` | existing digits/defaults/ceiling cases unchanged | same |

Name tests with the requirement ID (`FR1`) so evidence can be mapped. Run
`node planning/check-planning.js`, `node planning/check-templates.js` plus the
matrix commands.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the boundaries, the zero branch and the agent-only exclusion. | — | — |
| 1 | independent reviewer | Non-blocking: the `.env.example` global note still listed only the older ranges; the branch carried the already-merged fg-99 closeout commit; the closeout was still needed and should name the count SHA. | Fixed the global note and the README tail, noted that the stacked commit did not affect the net diff, and the closeout records both the PR head and merged-master counts. | approved; merged as #422 |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `d4112af7` | Backend 200 suites / 2844 tests; env validation 35/35; lint 0 errors | Bounds the four remaining unconditional ranges and allows `0` or `10–3600` for the merge-queue interval; boundaries, zero padding and the zero branch pass, and the prior keys are unchanged. |
| 2026-12-06 | `5ff71647` | Merged master 200 suites / 2849 tests (PR head `a1c4da2b`: 200/2844); env validation 35/35; lint 0 errors | Merged as #422; closes fg-91 D1. |

`fg-101` D2 was closed on 2026-12-06 as already enforced by the agent:
`FIX_MAX_DURATION_MINUTES` clamps to 1–60 and `FIX_LEASE_SECONDS` rejects
outside 60–derived at startup (`AgentConfigTest`, run with
`mvn -Dtest=AgentConfigTest test`). No backend or agent code changed.
