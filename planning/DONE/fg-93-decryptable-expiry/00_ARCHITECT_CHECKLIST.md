---
id: "fg-93"
title: "Decryptable Previous-Secret Expiry"
status: done
priority: "P3"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-05"
updated: "2026-12-05"
pr: 408
branch: "feat/fg-93-decryptable-expiry"
depends_on: ["fg-90"]
---

# 00 — Decryptable Previous-Secret Expiry (fg-93)

> Light suite: one backend guard plus unit and real-PG tests; no API shape,
> DB migration, auth, permission or agent-boundary change.

## Why this ticket exists

`fg-90` requires the previous ciphertext to be present before the expiry is
advertised, but the receiver also requires it to decrypt. An undecryptable
value (for example after an `ENCRYPTION_KEY` rotation) still shows a live grace
window while old-secret deliveries are rejected. This closes `fg-90` D1.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The read reports `previousSecretExpiresAt` only when grace is enabled, the expiry is future, the ciphertext is present and it decrypts. | An undecryptable ciphertext with a future expiry reads as `null`; a valid one still returns the timestamp. |
| FR2 | The rotate response applies the same decryptability guard. | Rotating a repo whose current ciphertext is corrupt carries it to `previous` and returns `null`. |
| NFR1 | No new secret material is exposed; the consistent rows behave exactly as before and only one extra decrypt runs per response. | Existing read/rotate assertions pass; responses keep the same keys; the receiver path is untouched. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | A per-response decrypt is cheap enough for the settings read. | Read latency would grow. | One AES-256-GCM decrypt of a 64-char secret; only on an active grace. |
| A2 | The receiver's "cannot decrypt means unusable" rule is the right parity. | The UI could still differ for verify-only failures. | `GitWebhookService` wraps `decrypt` in the previous-secret branch. |
| A3 | A decryptable but signature-invalid old secret cannot be detected without a delivery payload, so decryptability is the practical parity limit. | The card may show a grace for a secret the provider signs incorrectly. | Documented limitation; the receiver still rejects the delivery. |

## Change impact

`n/a` — backend-only defensive mapping; no API shape, DB schema, auth,
permission, migration, job or deployment change.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #408, merged `380dcc09` | ☑ |
| Implementation merged | `380dcc09` (head `7f4daf35`) | ☑ |
| Verification results | `03` → Results (backend 199/2830 on the branch, 200/2835 at the merge commit; real-PG rotation 6/6; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Warn the operator when a stored previous ciphertext cannot be decrypted instead of silently hiding the expiry | self | UX | fg-104 | done (fg-104 #431, `f357f7c4`) |
| D2 | Also gate on the current ciphertext so a corrupt/absent current secret never advertises a previous grace | fg-93 review | Reliability | fg-95 | done (fg-95 #411, `132ef425`) |

## Decisions needed from the user

*None.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
