# 03 — Implementation (fg-79)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Validate at startup** — add the alert threshold to `optionalEnvVars`
   with default 3 — verify: `envValidation` unit test.
2. **Document the failure mode** — say in `.env.example` that a non-numeric or
   negative value fails startup — verify: file review.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/utils/envValidation.js` | MODIFY | Validate `GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD` (default 3). |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | Default, accepted value and rejected negative/non-numeric. |
| `.env.example` | MODIFY | Comment states out-of-range values clamp and non-numeric/negative fails startup. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#380)`. |
| `planning/DONE/fg-76-retention-health-alerts/00_ARCHITECT_CHECKLIST.md` | MODIFY | D3 points at fg-79 as `in review`. |
| `planning/fg-79-retention-alert-env/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `envValidation.test.js` | default 3, accepted value, rejected negative/non-numeric | `cd backend && npx jest src/__tests__/envValidation.test.js --runInBand` |
| NFR1 | Backend unit | `gitWebhookDeliveryRetention.test.js`, `gitWebhookComposeWiring.test.js` | resolver default/clamp/fallback and Compose forwarding unchanged | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js src/__tests__/gitWebhookComposeWiring.test.js --runInBand` |

Name tests with the requirement ID (`FR1`) so evidence can be mapped. Run
`node planning/check-planning.js`, `node planning/check-templates.js` plus the
matrix commands.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of default, invalid values and unchanged resolver. | — | — |
| 1 | independent reviewer | Non-blocking: NFR1 said docs were unchanged while `.env.example` changed; the comment omitted the clamp; `03` omitted the index/register edits; the review record had only round 0. | NFR1 now says Compose is unchanged and `.env.example` documents the behavior, the comment mentions out-of-range clamping, the per-file table lists the index and fg-76 D3 edits, and this round is recorded. | `73c167f7` |
| 2 | independent reviewer (current pass) | Process: the record needed this separate-review row. Precision: `.env.example`/the docs said malformed values fail startup, but the shared `parseInt` validator accepts `3abc` as 3 and truncates `3.5`. Coordination: #378 and #380 conflicted in the two index files. | Added this row; narrowed the comments and claims to “non-numeric or negative” and recorded strict parsing as D2 rather than widening this slice; rebased onto master after #378 merged, which resolves the index conflict. | passed at `51c9a98f`; merged `891107af` (#380) |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `cece17d7` | Backend 199 suites / 2802 tests; env validation 24/24; retention 33/33; wiring 7/7; lint 0 errors | Startup validation of the alert threshold with default 3 and rejection of non-numeric/negative values; the runtime resolver, clamp and Compose wiring are unchanged. |
| 2026-12-03 | `73c167f7` | Docs/config only (planning 13 suites; lint unchanged) | Review nits: NFR1 wording, clamp in the env comment, index/register per-file rows and this review round. |
| 2026-12-03 | merged `891107af` | Jenkins PR-380 SUCCESS (final head `51c9a98f`) | Merged as #380; closes `fg-76` D3. fg-79 D1 (cadence log) and D2 (strict integer parsing) remain deferred. |
