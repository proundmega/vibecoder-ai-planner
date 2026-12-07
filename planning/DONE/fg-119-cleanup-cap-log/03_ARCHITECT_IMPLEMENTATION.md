# 03 — Implementation (fg-119)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Detect completion at the cap** — keep the loop index outside the `for`
   initializer and warn when it reaches the cap — verify: service tests.
2. **Keep the normal drain quiet** — a partial batch breaks early and must not
   warn — verify: the second service test.
3. **Link the deferred item** — point `fg-117` D1 here and index the suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitProjectService.js` | MODIFY | Warn once when every allowed batch ran full. |
| `backend/src/__tests__/gitWebhooks.test.js` | MODIFY | Capped-pass warning and quiet partial-drain tests, including the final allowed pass. |
| `planning/DONE/fg-117-secret-cleanup-batching/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-119. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#465)`, then `Merged (#465, d6772073)`. |
| `planning/DONE/fg-119-cleanup-cap-log/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `gitWebhooks.test.js` | capped pass warns; partial drain stays quiet | `cd backend && npx jest src/__tests__/gitWebhooks.test.js --runInBand` |
| NFR1 | Backend | full suite + lint | return value and partial-error accounting unchanged | `cd backend && npm test && npm run lint` |

Name tests with the requirement ID (`FG-119 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the cap/partial boundary and the unchanged return value. | — | — |
| 1 | independent reviewer | Non-blocking: add a boundary test where the partial batch lands on the final allowed pass; A1 already acknowledges the exact-drain false positive; the per-tick warning is intended but log volume depends on the interval. | Added the final-pass partial test, kept the documented A1 false positive, added A4 for per-tick repetition and deferred throttling as D3. | approved; merged as #465 |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-07 | `1409b912` | Backend 206 suites / 2952 tests; targeted 48/48; lint 0 errors | Warns once when every allowed batch runs full; a partial drain stays quiet; the cleared count and partial-error accounting are unchanged. |
| 2026-12-07 | `d6772073` | Merged #465 (head `9eca3c89`); closeout head after #467: backend 206 suites / 2955 tests; targeted 49/49; lint 0 errors | Merged; closes fg-117 D1. Adds the final-pass partial-batch boundary test and documents the per-tick repetition (throttling deferred as D3). |
