# 03 — Implementation (fg-93)

## Plan

1. Extend the active-expiry helper: value, ciphertext, grace and future checks
   stay, then attempt a decrypt and hide the expiry on failure.
2. Cover an undecryptable read and rotate row in unit tests.
3. Cover the real-PG case by corrupting the stored ciphertext.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitProjectService.js` | MODIFY | Decrypt the previous ciphertext before returning the expiry. |
| `backend/src/__tests__/gitWebhooks.test.js` | MODIFY | FR1/FR2 undecryptable read and rotate cases. |
| `backend/src/__tests__/integration/gitWebhookRotationGrace.integration.test.js` | MODIFY | Real-PG corrupt-ciphertext read/rotate assertions. |
| `planning/fg-93-decryptable-expiry/*` | CREATE | This suite. |

Lane size: **3 code files / 82 changed lines**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + real PG | `gitWebhooks.test.js`, rotation integration | undecryptable vs valid read | unit and integration commands |
| FR2 | Backend unit + real PG | same | corrupt current ciphertext carried to previous returns null | same |
| NFR1 | Backend unit | same | keys unchanged, receiver untouched, valid rows still return the expiry | unit command |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the undecryptable read/rotate unit and real-PG cases and the valid-row regression. | — | — |
| 1 | independent reviewer | No blocking. Current-ciphertext parity gap is pre-existing and outside D1; the real-PG FR2 case did not prove rotate carried the corrupt current into previous; the one-shot decrypt throw was fragile. | Recorded the current-ciphertext gap as D2; cleared previous before the corrupt rotate and asserted the carry-over; switched to a value-scoped decrypt mock with an explicit attempted-value assertion. | passed |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `b0a15c13` | Backend 199 suites / 2830 tests (gitWebhooks 36); real-PG rotation 6/6; frontend 72/692; lint 0 errors | Read/rotate advertise the expiry only when the stored previous ciphertext decrypts; corrupt values return null while valid rows and the new secret stay unchanged. |
| 2026-12-05 | `4394d45a` | Backend 199/2830 (gitWebhooks 36); real-PG rotation 6/6; lint 0 errors | Review follow-up: value-scoped decrypt mock with an attempted-value assertion; real-PG FR2 now clears previous and proves the corrupt current is carried over; D2 records the current-ciphertext parity gap. |
| 2026-12-05 | `380dcc09` | Jenkins PR-408; backend 200/2835 at the merge (199/2830 on the branch); real-PG rotation 6/6; lint 0 errors | Merged as #408 (head `7f4daf35`); closes `fg-90` D1. D2 (current-ciphertext parity) is in review as fg-95; D1 (operator warning) has no ticket yet. |
