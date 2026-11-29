# 03 — Implementation (fg-61)

> Lightweight suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Contents API** — implement `getFileContent` with ref default, base64
   decoding and safe path encoding — verify: `gitProviders.test.js`.
2. **Negative cases** — 404, directory and traversal paths — verify:
   `gitProviders.test.js`.
3. **Evidence** — record the result and close fg-57 D14 on merge — verify:
   `planning/check-planning.js`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/providers/git/forgejo.js` | MODIFY | Add safe file-path encoding and a contents read. |
| `backend/src/__tests__/gitProviders.test.js` | MODIFY | Cover decode/ref, 404, directory and traversal. |
| `planning/fg-61-forgejo-file-content/00_ARCHITECT_CHECKLIST.md` | CREATE | Requirements and status. |
| `planning/fg-61-forgejo-file-content/03_ARCHITECT_IMPLEMENTATION.md` | CREATE | Plan, matrix and result. |
| `planning/DONE/fg-57-git-provider-abstraction/00_ARCHITECT_CHECKLIST.md` | MODIFY | Point D14 at this follow-up. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/gitProviders.test.js` | base64 file is decoded with the ref | `cd backend && npx jest src/__tests__/gitProviders.test.js --runInBand` |
| FR2 | Backend unit | `backend/src/__tests__/gitProviders.test.js` | 404/directory return null; absolute, Windows/UNC, backslash and traversal paths are rejected | `cd backend && npx jest src/__tests__/gitProviders.test.js --runInBand` |
| NFR1 | Backend unit | `backend/src/__tests__/gitProviders.test.js` | path segments are encoded | `cd backend && npx jest src/__tests__/gitProviders.test.js --runInBand` |

Name tests with the requirement ID (`FR1`) so `fg-51` can map the evidence.

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/gitProviders.test.js --runInBand
cd backend && npm test
cd frontend && npm test -- --run
cd frontend && npx vitest run src/__tests__/api-contract.test.ts
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | Blocking: absolute/Windows/UNC paths were accepted; Plan merged was checked while the PR was in review. | Rejected leading `/`, backslash, drive and UNC paths with tests; set Plan merged to pending. | passed; merged as `5ba4515` (#290) |
| 1 | reviewer | None blocking; non-blocking: stale PR test count, missing trailing newline, redundant D22 wording. | Corrected the PR count to 175/2215, restored the final newline and reworded D22. | this PR (#297) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-11-29 | `602b625` (PR #290) | Backend 175 suites / 2206 tests; frontend 71 files / 621 tests; contract 39 | FR1/FR2/NFR1 pass: base64 decode with ref, 404/directory null, traversal rejection, segment encoding |
| 2026-11-29 | `20723c7` | Forgejo 9.0.3 real-server integration 1/1 | Real contents smoke: `getFileContent` read the ticket-branch file, decoded base64 and returned its text. GitLab, the full worker run and live SSH remain `fg-57` D22. |
