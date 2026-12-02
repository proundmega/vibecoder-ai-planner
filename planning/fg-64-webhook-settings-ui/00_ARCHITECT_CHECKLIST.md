---
id: "fg-64"
title: "Webhook Settings UI"
status: in_review
priority: "P2"
effort: "Small"
scope: "Frontend"
created: "2026-12-02"
updated: "2026-12-02"
pr: 334
branch: "feat/fg-64-webhook-settings"
depends_on: ["fg-63"]
---

# 00 — Webhook Settings UI (fg-64)

> Restored to `fg-64` after the merge-revert suite was renumbered to `fg-67`
> (#341), freeing the ID. Slice A is #334; slice B is stacked, and `fg-66` is
> the delivery-retention suite (#339). The branch name already says fg-64.
>
> Lightweight suite: a small, single-layer change with no API/DB contract,
> auth/permission, migration, or agent-boundary change. Use the full templates
> when any of those apply.

Slices: A (#334, read-only card) and B (rotate/copy, stacked); the delivery
viewer is `fg-65` (#337/#340).

## Why this ticket exists

`fg-63` added the signed webhook receiver and owner-only read/rotate endpoints,
but the provider must be configured by hand: the owner has to call the API to
learn the receiver URL, rotate a secret and then paste it into the provider.
`fg-63` D2 tracks the frontend setup/rotate form. This ticket adds the
webhook section to the existing Git settings page so an owner can read the
receiver state and rotate the secret without leaving the app.

The delivery audit viewer is `fg-65`; this suite links to it rather than
duplicating it.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Show the active provider's webhook state. | With `GET /git/:projectId/repo/:provider/webhook` returning `{ configured: true, webhookUrl, createdAt }` the card renders "Configured", the receiver URL and the creation date; `configured: false` renders "Not configured" without a date; `webhookUrl: null` renders an explicit "not configured by this deployment" note. |
| FR2 | Rotate the secret with a one-time reveal. | The Rotate action calls `POST /git/:projectId/repo/:provider/webhook/secret` once, renders the returned secret in a one-time panel, and copying writes it to the clipboard; the panel clears when the provider changes or the card unmounts. |
| FR3 | Render only where webhooks work and fail safely. | The card renders only when the active provider reports `supportsWebhooks`; a read failure shows an inline error and leaves the rest of the page usable; a rotate failure shows an inline error while the receiver URL, creation time and Rotate action stay visible and retryable. |
| NFR1 | The secret never persists client-side. | The secret is not written to `localStorage`, `sessionStorage` or the URL, is absent from the DOM after the card clears, and is cleared on provider change and unmount. |
| NFR2 | The card reuses the existing access gate. | The page's owner/super-admin gate remains the only entry point; the card adds no new permission path and is not rendered for members or non-owner project admins (covered by `fg-62`). |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The `fg-63` owner read/rotate endpoints keep their response shape (`provider`, `configured`, `webhookUrl`, `createdAt`, plus one-time `secret`). | The client normalizer and the card would need a contract change. | `backend/src/controllers/gitController.js` webhook handlers; `GitProjectService.getWebhookInfo`/`rotateWebhookSecret`; `fg-63` #328. |
| A2 | `GET /api/v1/git/providers` exposes `supportsWebhooks`. | The card would render for `local`/branch-only providers and fail on read. | `backend/src/providers/git/GitProvider.js` capability rows; `fg-63` B2a. |
| A3 | The Clipboard API may be unavailable (non-secure context). | Copy would silently do nothing. | The card falls back to a visible "Copy failed — select the secret" state and keeps the text selectable. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Slice A (#334) | Read-only card: capability flag, `getWebhookInfo`, card state/URL/date and the view placement | `frontend/src/api/git.ts`, `WebhookSettingsCard.vue`, `GitConnections.vue` |
| Slice B (stacked) | Rotate/copy: `rotateWebhookSecret`, one-time reveal, clearing and the rotate-failure retry state | `frontend/src/api/git.ts`, `WebhookSettingsCard.vue` |
| API, DB, auth/permissions, jobs, agent | n/a — frontend-only consumption of existing owner endpoints | readiness gate |
| Shared contract | `GitCapabilities` gains the already-returned `supportsWebhooks` flag; no response shape changes | `frontend/src/api/git.ts` |
| Rollback | revert the slice | git revert |

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood
- [x] Every requirement above has a testable acceptance statement
- [x] Assumptions are listed (or explicitly none) with a validation path
- [x] The verification command/test is identified
- [x] No API, database, auth, migration or agent-boundary change is involved

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #334 — plan and implementation merge together | ☐ |
| Implementation completed | slice A `57119358` (PR #334); slice B `d2732279` (#342) | ☐ |
| Verification results | `03` → Results (slice A: 72/645; slice B: 72/653; contract 40; typecheck/build/lint clean) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Delivery audit viewer: list `git_webhook_deliveries` with outcome/error/event time. The API is `fg-65` (#337/#340); the card section consumes it in `fg-65` slice C. | fg-63 D2 | UX | fg-65 | open |
| D2 | Provider-side webhook setup stays manual (the card shows the URL and secret, but does not register the hook through the provider API). | self | UX | follow-up | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Rotation UX | Rotate immediately with a one-time reveal / confirm dialog first | Immediate reveal matches the one-time API and keeps the card small | immediate reveal |
