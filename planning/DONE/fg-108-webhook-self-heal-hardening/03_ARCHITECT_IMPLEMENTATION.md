# 03 — Implementation (fg-108)

## Plan

1. Scope the self-heal `UPDATE` to the ciphertext that was read and only reset
   the response row when it matched.
2. Treat the self-heal as best-effort: log a failure and still return the
   rotated one-time secret with the truthful usability flags.
3. Cover the scoped write, the `rowCount: 0` race and the failed-write path.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitProjectService.js` | MODIFY | Conditional self-heal write; best-effort failure. |
| `backend/src/__tests__/gitWebhooks.test.js` | MODIFY | FR1/FR2 regression tests. |
| `planning/fg-108-webhook-self-heal-hardening/*` | CREATE | This suite. |

Lane size: **2 code files / 100 changed lines**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `gitWebhooks.test.js` | scoped `WHERE`/params; `rowCount: 0` leaves state | `cd backend && npx jest src/__tests__/gitWebhooks.test.js --runInBand` |
| FR2 | Backend unit | `gitWebhooks.test.js` | clear write rejects → secret returned, warning stays, warn logged | same |
| NFR1 | Backend unit + real PG | `gitWebhooks.test.js`, `gitWebhookRotationGrace.integration.test.js` | success path and existing info fields unchanged | `cd backend && npm test`; real-PG command |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the scoped write, the `rowCount: 0` race, the failed-write path and the unchanged success path. | — | — |
| 1 | independent reviewer | Non-blocking: the suite had no `PENDING`/roadmap row and marked "Plan merged" before the PR merged. | Added both index rows in #439 and left the box unchecked until merge. | passed |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-06 | `141f7fb1` | Backend 201 suites / 2863 tests; real-PG rotation 7/7; lint 0 errors | The self-heal matches the ciphertext it read and does not clobber a concurrent previous; a failed clear still returns the one-time secret with the truthful warning. |
| 2026-12-06 | `62a6334c` | Merged master 201 suites / 2869 tests (PR head `34ca19d3`: 201/2863); real-PG rotation 7/7; lint 0 errors | Merged as #439. The write is scoped to the ciphertext read and best-effort, so a concurrent rotate is not clobbered and the one-time secret survives a failed cleanup. |
