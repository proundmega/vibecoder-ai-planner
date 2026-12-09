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
| FR1 | Backend provider | `gitProviders.test.js` | newest environment match, success, failure/canceled, URL | `cd backend && npx jest src/__tests__/gitProviders.test.js --runInBand` |
| FR2 | Backend provider | `gitProviders.test.js` | missing, invalid input, retryable 503 | same |
| FR3 | Backend unit | `gitProviders.test.js`, `postMergeVerificationService.test.js` | capability, GitLab poll, unsupported-provider gate | `cd backend && npx jest src/__tests__/gitProviders.test.js src/__tests__/postMergeVerificationService.test.js --runInBand` |
| NFR1 | Existing suites | `backend && npm test` | other providers/verification paths unchanged; no generated API diff | `cd backend && npm test` |

Name tests with the requirement ID (`FG-123 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the state mapping, URL sanitization and the unsupported-provider path. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-08 | `dd239efa` | Backend 207 suites / 2971 tests; targeted 136/136; lint 0 errors | Adds GitLab deployment polling, state mapping, URL sanitization, bounded pagination and the capability/verifier tests. |
