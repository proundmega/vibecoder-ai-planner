# 03 — Implementation (fg-123)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Advertise the capability** — mark GitLab `supportsDeployments` — verify:
   capability assertion.
2. **Read deployments** — add `getDeploymentStatus` with filters, state
   normalization, URL sanitization and bounded pagination — verify: provider
   tests.
3. **Wire the verifier test** — assert GitLab is polled and move the
   unsupported case to Forgejo — verify: service test.
4. **Link the deferred item** — point fg-114 D1 here and index the suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/providers/git/GitProvider.js` | MODIFY | GitLab `deployments: true`. |
| `backend/src/providers/git/gitlab.js` | MODIFY | `getDeploymentStatus`, state mapping, newest selection, pagination. |
| `backend/src/__tests__/gitProviders.test.js` | MODIFY | Capability plus success/failure/missing/error coverage. |
| `backend/src/__tests__/postMergeVerificationService.test.js` | MODIFY | GitLab poll test; unsupported case uses Forgejo. |
| `planning/DONE/fg-114-post-merge-deploy-preview/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-123 for GitLab; Forgejo remains. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-123-gitlab-deploy-preview/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend provider | `gitProviders.test.js` | SHA + environment match, newer other-commit ignored, success, failure/canceled, pending, updated_at precedence, unsafe URL, deploy-job URL ignored | `cd backend && npx jest src/__tests__/gitProviders.test.js --runInBand` |
| FR2 | Backend provider | `gitProviders.test.js` | only-other-SHA missing, invalid input, retryable 503, multi-page, 50-page cap | same |
| FR3 | Backend unit | `gitProviders.test.js`, `postMergeVerificationService.test.js` | capability, GitLab poll, unsupported-provider gate | `cd backend && npx jest src/__tests__/gitProviders.test.js src/__tests__/postMergeVerificationService.test.js --runInBand` |
| NFR1 | Existing suites | `backend && npm test` | other providers/verification paths unchanged; no generated API diff | `cd backend && npm test` |

Name tests with the requirement ID (`FG-123 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the state mapping, URL sanitization and the unsupported-provider path. | — | — |
| 1 | reviewer | GitLab has no `sha` filter, so a newer deployment of another commit could satisfy or fail the gate; pagination/pending/URL/updated_at/deploy-job fallback coverage was missing; the branch was behind master and the final-head evidence was incomplete. | Removed the `sha` query and filter `deployment.sha` client-side; dropped the CI job URL fallback; added other-SHA, pending, unsafe-URL, updated_at, multi-page and page-cap tests; merged master `dd5606c1` and reran the full/planning/check-claims pipeline; added the evidence rows and this round. | approved; final head `d15483b2` (Jenkins #3); merged `c932bfd6` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-08 | `dd239efa` | Backend 207 suites / 2971 tests; targeted 136/136; lint 0 errors | Adds GitLab deployment polling, state mapping, URL sanitization, bounded pagination and the capability/verifier tests. |
| 2026-12-08 | `2cdf8811` (Jenkins #2) | Backend 207 suites / 2971 tests; targeted 136/136; lint 0 errors | Docs head with the suite and first results; Jenkins PR-477 #2 SUCCESS. |
| 2026-12-08 | `51ef9d6c` | Backend 207 suites / 2978 tests; targeted 143/143; lint 0 errors | Review round 1: client-side SHA matching, dropped CI job URL, added the other-SHA, pending, unsafe-URL, updated_at, pagination and page-cap tests; merged master `dd5606c1` (fg-49 checks) and reran planning/check-claims. |
| 2026-12-08 | `d15483b2` (final reviewed head; Jenkins #3) | Backend 207 suites / 2978 tests; targeted 143/143; lint 0 errors | Final reviewed head; Jenkins PR-477 #3 SUCCESS. |
| 2026-12-08 | merged `c932bfd6` | Backend 207 suites / 2978 tests; targeted 143/143; lint 0 errors | Merged as #477; closes the GitLab half of the fg-114 D1 follow-up. Forgejo deployment verification and dashboard surfacing remain deferred. |
