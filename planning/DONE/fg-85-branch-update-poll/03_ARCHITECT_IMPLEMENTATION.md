# 03 — Implementation (fg-85)

> Light suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Bounded polling** — after the provider update, re-read until the state or
   head changes, with injected sleep for tests — verify:
   `branchUpdateService.test.js`.
2. **Config** — clamped attempts/seconds, Compose forwarding and route docs —
   verify: clamp tests + file review.
3. **Index and evidence** — advance `fg-36` D6 on merge — verify:
   `planning/check-planning.js`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/BranchUpdateService.js` | MODIFY | `pollAttempts`/`pollSeconds`, injected `sleep`, bounded poll loop, `polls`/`pollError`. |
| `backend/src/__tests__/branchUpdateService.test.js` | MODIFY | Poll success, head change, exhaustion, poll failure, single-attempt and clamp tests. |
| `backend/src/api/git.js` | MODIFY | Document the poll behavior on the update-branch route. |
| `.env.example`, `docker-compose.yml` | MODIFY | Document/forward the two settings. |
| `planning/fg-85-branch-update-poll/*` | CREATE | This suite. |
| `planning/DONE/fg-36-merge-lifecycle/00_ARCHITECT_CHECKLIST.md` | MODIFY | D6 points at fg-85. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/branchUpdateService.test.js` | `FR1 polls until the async update changes the state`; `FR1 resolves when the head changes before the state catches up` | `cd backend && npx jest src/__tests__/branchUpdateService.test.js --runInBand` |
| FR2 | Backend unit | `branchUpdateService.test.js` | `FR2 exhausts the bounded polls and stays retryable`; `FR2 stops polling when a re-read fails`; `FR2 keeps the update when the first re-read fails` | same |
| NFR1 | Backend unit | `branchUpdateService.test.js` | `NFR1 honors a single poll attempt without sleeping`; `NFR1 clamps the poll settings`; `NFR1 caps the total poll budget below the request timeout` | same |
| NFR2 | Backend unit | `branchUpdateService.test.js`, `gitRoutes.test.js` | the existing conflict/unsupported/error and route tests still pass; the OpenAPI/client include `polls`/`pollError` | `cd backend && npx jest src/__tests__/branchUpdateService.test.js src/__tests__/gitRoutes.test.js --runInBand` |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/branchUpdateService.test.js --runInBand
cd backend && npx jest src/__tests__/gitRoutes.test.js --runInBand
cd backend && npm test
cd backend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None. Self-check of the poll loop, bounded waits and the unchanged conflict/unsupported paths. | — | — |
| 1 | independent reviewer | The initial post-update re-read was outside the try/catch, so a provider failure after a successful update returned 502; `polls`/`pollError` were not in the API contract; PENDING said in progress; the review record was a placeholder. | The first re-read now falls back to `before` with `pollError` and `updated: true`; the OpenAPI schema/client include the two fields; a total poll budget of 20s keeps the default route timeout safe; PENDING says In review (#391); this record is filled. | passed at `64af5371` |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `f738bf9d` | Backend 2815; branch update + git routes 96; lint 0 errors | FR1/FR2/NFR1/NFR2 pass: the service polls twice by default and stops on a state or head change; exhaustion stays retryable; a failed re-read stops polling without failing the update; one attempt never sleeps; attempts clamp 1–10 and seconds 1–10; existing conflict/unsupported/provider-error and route behavior is unchanged. No DB, auth, frontend or agent change. |
| 2026-12-03 | `bef3f666` | Backend 2817; branch/route 98; lint 0 errors | Review fix: the initial re-read now falls back to `before` with `pollError`; a 20s total poll budget; `polls`/`pollError` are in the OpenAPI schema and generated client; PENDING and the review record are aligned. |
| 2026-12-04 | merged `6f5cb4ad` | Jenkins PR-391 #4 SUCCESS (final head `09a9846c`); backend 2817; branch/route 98 | Merged as #391; closes `fg-36` D6. fg-85 D1 (provider capability flag) and D2 (webhook-based completion) remain deferred. |
