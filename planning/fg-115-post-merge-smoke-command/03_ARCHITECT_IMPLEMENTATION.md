# 03 — Implementation (fg-115)

> Light suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Setting + validation** — `post_merge_smoke_command` and timeout on the
   project, API-first.
2. **Agent smoke run** — a bounded one-shot command at the merge commit in the
   sandbox, never publishing.
3. **Verification state** — run after the deploy gate; map failure/timeout to an
   incident/audit; fail closed when no sandbox is available.
4. **Tests + docs** — route/validator, agent processor and service coverage.

## Per-file changes (planned)

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/0xx_post_merge_smoke_command.sql` | CREATE | project setting + rollback |
| `backend/src/services/PostMergeVerificationService.js` | MODIFY | smoke state after deploy |
| `agent/.../FixTicketProcessor` / a bounded smoke runner | MODIFY/CREATE | run the command without publishing |
| tests | MODIFY/CREATE | validator, agent, service |

## Verification matrix (planned)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | project route/validator tests | bounded command; blank disables | `cd backend && npx jest src/__tests__/gitRoutes.test.js --runInBand` |
| FR2 | Agent unit | smoke-runner/processor tests | command, cwd, timeout, no publish | `cd agent && mvn -q test` |
| FR3 | Backend/agent | service + processor tests | success, failure, timeout, sandbox unavailable; only the transition winner notifies | both suites |
| NFR1 | Both | existing suites | blank setting unchanged; no credential env is passed to the sandbox command | both suites |

## Verification commands

```bash
cd backend && npx jest src/__tests__/postMergeVerificationService.test.js src/__tests__/gitRoutes.test.js --runInBand
cd agent && mvn -q test
cd backend && npm test
```

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | planned | Not implemented; starts after fg-114. |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None. Planned as the agent-boundary half of fg-36 D13. | — | — |
