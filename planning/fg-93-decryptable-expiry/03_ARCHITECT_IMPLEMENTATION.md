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

Lane size: **3 code files**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + real PG | `gitWebhooks.test.js`, rotation integration | undecryptable vs valid read | unit and integration commands |
| FR2 | Backend unit + real PG | same | corrupt current ciphertext carried to previous returns null | same |
| NFR1 | Backend unit | same | keys unchanged, receiver untouched, valid rows still return the expiry | unit command |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | Pending self-check. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | Pending | Pending | Pending |
