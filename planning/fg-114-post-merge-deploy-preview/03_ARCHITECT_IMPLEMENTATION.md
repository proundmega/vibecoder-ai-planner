# 03 — Implementation (fg-114)

> Light suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Setting + migration** — migration 077 adds
   `projects.post_merge_deploy_environment` with a length check; the project
   model/service/controller/validator expose and clear it.
2. **Provider contract** — `supportsDeployments` plus
   `GitProjectService.getDeploymentStatus`; GitHub reads Deployments/statuses
   with bounded pagination and normalized success/failure/pending/missing.
3. **Verifier** — after green checks, poll the configured environment until the
   existing deadline; map success/failure/pending/unsupported to distinct
   outcomes and incidents.
4. **Tests + docs** — project model/service/validator, GitHub provider and
   verifier coverage; full backend + lint.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/077_post_merge_deploy_environment.sql` | CREATE | project setting + rollback |
| `backend/src/migrations/077_post_merge_deploy_environment_rollback.sql` | CREATE | rollback |
| `backend/src/migrations/apply.js` | MODIFY | register 077 |
| `backend/src/models/project.js` | MODIFY | deploy environment field/SQL |
| `backend/src/services/ProjectService.js` | MODIFY | update/clear setting |
| `backend/src/controllers/projectController.js`, `backend/src/validators/projects.js` | MODIFY | expose/validate setting |
| `backend/src/providers/git/GitProvider.js` | MODIFY | `supportsDeployments` |
| `backend/src/providers/git/github.js`, `backend/src/providers/github/index.js` | MODIFY | GitHub deployment read |
| `backend/src/services/GitProjectService.js` | MODIFY | project-scoped deployment read |
| `backend/src/services/PostMergeVerificationService.js` | MODIFY | deploy poll/outcomes |
| `backend/src/__tests__/postMergeVerificationService.test.js` | MODIFY | deploy success/pending/failure/timeout/unsupported/error |
| `backend/src/__tests__/githubMergeChecks.test.js` | MODIFY | deployment normalization/validation |
| `backend/src/__tests__/gitProviders.test.js` | MODIFY | capability |
| `backend/src/__tests__/projectModel.test.js`, `projectService.test.js`, `validation.test.js` | MODIFY | setting mapping/update/validation |
| `planning/fg-114-post-merge-deploy-preview/*` | MODIFY | This suite |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index/status |
| `planning/THREE_WORKER_PLANS.md` | MODIFY | Record the requested overage |

No auth, frontend or existing-data migration.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `postMergeVerificationService.test.js`, `projectService.test.js`, `validation.test.js` | `passes checks and the configured deploy preview`; `waits for a pending deployment...`; setting update/clear and bounds | `cd backend && npx jest src/__tests__/postMergeVerificationService.test.js src/__tests__/projectService.test.js src/__tests__/validation.test.js --runInBand` |
| FR2 | Backend unit | `postMergeVerificationService.test.js` | `fails a failed deployment...`; `times out a pending deployment...`; `fails closed when the provider has no deployments API`; `retries a deployment provider error...` | `cd backend && npx jest src/__tests__/postMergeVerificationService.test.js --runInBand` |
| FR3 | Backend unit | `githubMergeChecks.test.js`, `gitProviders.test.js` | newest deployment/status, failure/pending normalization, missing, invalid SHA/env, retryable read error, capability | `cd backend && npx jest src/__tests__/githubMergeChecks.test.js src/__tests__/gitProviders.test.js --runInBand` |
| NFR1 | Backend unit | existing verification/project suites | blank setting keeps the checks-only path; provider error retryable; provider error text is redacted in the incident/audit | `cd backend && npx jest src/__tests__/postMergeVerificationService.test.js src/__tests__/projectService.test.js --runInBand` |

## Verification commands

```bash
cd backend && npx jest src/__tests__/postMergeVerificationService.test.js src/__tests__/githubMergeChecks.test.js src/__tests__/gitProviders.test.js src/__tests__/projectModel.test.js src/__tests__/projectService.test.js src/__tests__/validation.test.js --runInBand
cd backend && npm test
cd backend && npm run lint
```

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-06 | working tree | Backend full 2904; targeted 246; lint 0 errors | FR1–FR3/NFR1 implemented: the opt-in `post_merge_deploy_environment` is validated, GitHub Deployments are normalized, green checks plus a successful deploy pass, and failure/timeout/unsupported/provider-error outcomes are distinct. No auth/frontend/existing-data change. |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None. Scope split from fg-36 D13; GitHub first, smoke command deferred. | — | — |
