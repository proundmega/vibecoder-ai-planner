# 03 — Implementation (fg-111)

> Light suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Setting + migration** — add `post_merge_deploy_environment`, expose it on
   `PUT /projects/:id`, validate bounded text/blank.
2. **Provider contract** — add `supportsDeployments` and
   `getDeploymentStatus`; implement GitHub Deployments/statuses with bounded
   pagination and normalized states.
3. **Verifier** — after green checks, poll the configured environment until the
   existing deadline; map success/failure/pending/unsupported to distinct
   outcomes and incidents.
4. **Tests + docs** — provider, service, route/migration and real-PG coverage.

## Per-file changes (planned)

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/0xx_post_merge_deploy_environment.sql` | CREATE | project setting + rollback |
| `backend/src/providers/git/GitProvider.js` | MODIFY | deployment capability |
| `backend/src/providers/git/github.js`, `backend/src/providers/github/index.js` | MODIFY | GitHub deployment read |
| `backend/src/services/GitProjectService.js` | MODIFY | read the setting |
| `backend/src/services/PostMergeVerificationService.js` | MODIFY | deploy poll/outcomes |
| `backend/src/api/v1/*`, `backend/src/validators/*` | MODIFY | project setting validation |
| tests | MODIFY/CREATE | provider, service, route/migration |

## Verification matrix (planned)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `postMergeVerificationService.test.js`, `gitRoutes.test.js` | green checks + success deploy; pending→success; blank setting unchanged; route accepts blank/bounded environment and rejects invalid | `cd backend && npx jest src/__tests__/postMergeVerificationService.test.js src/__tests__/gitRoutes.test.js --runInBand` |
| FR2 | Backend unit | `postMergeVerificationService.test.js` | failure/error/inactive; timeout; unsupported provider | same |
| FR3 | Backend unit | `githubProvider.test.js` / `gitProvider.test.js` | newest deployment, status normalization, empty, pagination, provider error | `cd backend && npx jest src/__tests__/githubProvider.test.js src/__tests__/gitProvider.test.js --runInBand` |
| NFR1 | Backend unit | existing merge-verification suites | blank setting keeps the old path; provider error retryable; provider error text is redacted in the incident/audit | same |

## Verification commands

```bash
cd backend && npx jest src/__tests__/postMergeVerificationService.test.js src/__tests__/githubProvider.test.js src/__tests__/gitProvider.test.js src/__tests__/gitRoutes.test.js --runInBand
cd backend && npm test
cd backend && npm run lint
```

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | planned | Not implemented. |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None. Scope split from fg-36 D13; GitHub first, smoke command deferred. | — | — |
