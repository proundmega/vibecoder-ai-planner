# 03 — Implementation (fg-92)

## Plan

1. Add `GitWebhookInfo`/`GitWebhookSecret` component schemas.
2. Reference them from the read/rotate 200 `data` responses.
3. Regenerate the tracked spec and frontend client.
4. Lock the schema/payload parity with a contract test.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/api/openapi-spec.js` | MODIFY | Two webhook component schemas. |
| `backend/src/api/git.js` | MODIFY | Read/rotate 200 content refs. |
| `backend/src/api/openapi-generated.json` | MODIFY (generated) | Regenerated spec. |
| `frontend/src/api/generated/services/GitService.ts` | MODIFY (generated) | Typed return values. |
| `frontend/src/api/generated/models/GitWebhookInfo.ts` | CREATE (generated) | Read model. |
| `frontend/src/api/generated/models/GitWebhookSecret.ts` | CREATE (generated) | Rotate model. |
| `frontend/src/api/generated/index.ts` | MODIFY (generated) | Model exports. |
| `backend/src/__tests__/openapiGitWebhookContract.test.js` | CREATE | Parity and route-ref regression tests. |

Lane size: **8 code files / 326 changed lines** (5 generated artifacts; the spec and client are most of the diff); planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend spec + service | `openapiGitWebhookContract.test.js` | read keys equal the schema; nullable date-time; no snake_case | `cd backend && npx jest src/__tests__/openapiGitWebhookContract.test.js --runInBand` |
| FR2 | Backend spec | same | rotate keys/secret and both 200 route refs | same |
| NFR1 | Backend + generated client | same, `gitWebhooks.test.js`, frontend typecheck | payload unchanged, no secret in read, tracked spec equals the live JSDoc output, client typechecks | same + `cd frontend && npm run typecheck` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of schema/payload parity, route refs, nullable expiry and the generated diff. | — | — |
| 1 | independent reviewer | No blocking. The test label still said fg-91; schema `required` was checked one-directionally; NFR1 reproducibility was manual; rotate nullability is a safe superset. | Renamed the label to fg-92; both schemas now assert the exact required set; added a test that compares the tracked spec with the live JSDoc output; kept the superset nullability. | passed |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `ad23242d` | Backend 200 suites / 2833 tests (contract test 4); frontend 72 files / 692 tests; lint 0 errors; regeneration produces no extra diff | Component schemas match the read/rotate payloads, both routes reference them and the regenerated client types `previousSecretExpiresAt`. Suite renumbered from fg-91 to fg-92 (`650a7f46`) after a parallel lane claimed fg-91. |
| 2026-12-05 | `abaef58a` | Backend 200 suites / 2834 tests (contract test 5); frontend 72 files / 692 tests; lint 0 errors | Review follow-up: fg-92 label, exact required sets and a tracked-spec/live-JSDoc parity test. |
| 2026-12-05 | `06043886` | Jenkins PR-407; backend 200/2834 at that merge; frontend 72/692; lint 0 errors | Merged as #407 (head `40db6d33`); closes `fg-89` D2. D1 (CI drift check) and D2 (required wrapper) remain deferred. |
