# 03 — Implementation (fg-90)

## Plan

1. Select `webhook_previous_secret_encrypted` alongside the expiry in the read
   and rotate statements.
2. Pass its presence to the expiry helper; hide the timestamp when it is absent.
3. Cover the inconsistent-row read and rotate cases.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitProjectService.js` | MODIFY | Select the previous ciphertext and require it in the helper. |
| `backend/src/__tests__/gitWebhooks.test.js` | MODIFY | FR1/FR2/NFR1 inconsistent-row coverage; consistent rows include ciphertext. |
| `planning/fg-90-expiry-requires-ciphertext/*` | CREATE | This suite. |

Lane size: **2 code files / 44 changed lines**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + real PG | `gitWebhooks.test.js`, `integration/gitWebhookRotationGrace.integration.test.js` | future expiry without ciphertext is null; with ciphertext is returned; real-PG select/returning columns stay intact | unit command + `npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookRotationGrace.integration.test.js --runInBand` |
| FR2 | Backend unit | same | rotate mapping applies the same guard | same |
| NFR1 | Backend unit | same | ciphertext/secret absent from responses (read and rotate); consistent rows unchanged | unit command |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of consistent and inconsistent read/rotate rows. | — | — |
| 1 | independent reviewer | No blocking. Rotate NFR1 lacked an exact-shape/absence assertion; the guard checks ciphertext presence but not decryptability; A2 said “boolean presence” while the string is passed; unit tests cannot catch a dropped SQL column. | Added the rotate absence assertions; recorded the decryptability trade-off as D1; corrected A2; cite the real-PG rotation test for the SQL columns. | passed |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `5576ee4e` | Backend 199 suites / 2829 tests (gitWebhooks 35); real-PG rotation 5/5; lint 0 errors | Read/rotate require the stored previous ciphertext as well as an active expiry; inconsistent rows return null; the ciphertext stays server-side. |
| 2026-12-03 | `05c89025` | gitWebhooks 35/35; planning checks pass | Review follow-up: rotate responses assert the ciphertext/secret are absent; D1 records the decryptability trade-off; A2 wording and the real-PG SQL-column evidence are corrected. |
| 2026-12-04 | `bf1eeaf5` | Jenkins PR-401; backend 199/2829; real-PG rotation 5/5; lint 0 errors | Merged as #401 (head `4f659eb2`). The existing real-PG rotation suite is the indirect evidence that the new `SELECT`/`RETURNING` columns stay intact; the unit mocks cannot detect a dropped column. D1 (decryptability) remains open. |
