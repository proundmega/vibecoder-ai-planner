# 03 — Implementation (fg-95)

## Plan

1. Split the decrypt check into a small helper and require both the current and
   previous ciphertexts to decrypt.
2. Select the current ciphertext in the rotate `RETURNING` row.
3. Cover missing/corrupt current in unit tests and the real-PG read path.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitProjectService.js` | MODIFY | Require a decryptable current ciphertext for the expiry. |
| `backend/src/__tests__/gitWebhooks.test.js` | MODIFY | FR1/FR2 missing/corrupt current cases. |
| `backend/src/__tests__/integration/gitWebhookRotationGrace.integration.test.js` | MODIFY | Real-PG corrupt/missing current assertions. |
| `planning/fg-95-current-secret-guard/*` | CREATE | This suite. |

Lane size: **3 code files / 111 changed lines**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + real PG | `gitWebhooks.test.js`, rotation integration | missing/corrupt current hides the expiry; valid current still returns it | unit and integration commands |
| FR2 | Backend unit | `gitWebhooks.test.js` | rotate row with a corrupt current returns null | unit command |
| NFR1 | Backend unit | same | keys unchanged and consistent rows still return the expiry | unit command |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of missing/corrupt current on read/rotate and the valid-row regression. | — | — |
| 1 | independent reviewer | No blocking. The changed RETURNING column was only covered by the real-PG suite; the cheap-first decrypt skip was asserted only behaviorally. | Pinned the RETURNING current column in the unit test; assert no decrypt for expired and grace-0 rows. | passed |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `eeffe610` | Backend 200 suites / 2836 tests (gitWebhooks 37); real-PG rotation 7/7; frontend 72/692; lint 0 errors | Read/rotate advertise the expiry only when both the current and previous ciphertexts decrypt; consistent rows are unchanged. |
| 2026-12-05 | `c19ac86b` | gitWebhooks 37/37; lint 0 errors | Review follow-up: unit test pins the current ciphertext in the rotate RETURNING clause and asserts the cheap-first checks skip decrypting. |
| 2026-12-05 | `132ef425` | Jenkins PR-411; backend 200/2841 at the merge (200/2836 on the branch); real-PG rotation 7/7; frontend 72/692; lint 0 errors | Merged as #411 (head `271e18d6`); closes `fg-93` D2. D1 (current-secret health surface) remains open with no ticket yet. |
