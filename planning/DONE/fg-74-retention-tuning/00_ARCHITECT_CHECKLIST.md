---
id: "fg-74"
title: "Retention Tuning Env Vars"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
created: "2026-12-03"
updated: "2026-12-03"
pr: 366
branch: "feat/fg-74-retention-tuning"
depends_on: ["fg-66"]
---

# 00 — Retention Tuning Env Vars (fg-74)

> Lightweight suite: a small, single-layer change with no API/DB contract,
> auth/permission, migration, or agent-boundary change.

## Why this ticket exists

`fg-66` shipped webhook delivery retention with a hardcoded 6h interval, 1000
rows per batch and 20 batches per pass (`fg-66` D4). Operators cannot tune the
load on a busy database or slow the sweep down without a code change. This
ticket reads all three from env vars with the existing defaults and bounds.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The retention interval, batch size and batch cap come from `GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS`, `..._BATCH_SIZE` and `..._MAX_BATCHES`, defaulting to 21600s / 1000 / 20 and clamped to 60s–7d / 1–1000 / 1–20; Compose forwards all three to the API container. | Unit tests set each var and assert the resolver value and the `DELETE` parameters; the compose wiring test renders the file and asserts forwarding and interpolation; unset/invalid values keep the defaults. |
| FR2 | `.env.example` documents the three vars with their defaults and bounds. | The file lists the keys next to `..._RETENTION_DAYS`. |
| NFR1 | Unset/invalid env values preserve today’s behavior; explicit `purgeExpired`/`start` arguments still win. | Existing retention tests pass unchanged; new fallback tests pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The 6h/1000/20 defaults remain the right baseline. | A different default would change the sweep cadence. | `fg-66` chose them; the tests pin them. |
| A2 | A 7-day interval upper bound is enough for operators. | Longer pauses would need a larger cap. | Documented clamp; `0` still disables deletion via the days var. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Backend config | Read three env vars in the retention service; no API/DB change | `GitWebhookDeliveryRetentionService.js`, `.env.example` |
| Deploy/compose | Forward the three vars to the API service with the same defaults | `docker-compose.yml`, `gitWebhookComposeWiring.test.js` |
| Docs | README env table lists the vars | `README.md` |
| Scheduling | `start()` resolves the interval from env unless an explicit value is passed | `index.js` call is unchanged |
| Rollback | revert the resolver change | git revert |

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood
- [x] Every requirement above has a testable acceptance statement
- [x] Assumptions are listed (or explicitly none) with a validation path
- [x] The verification command/test is identified
- [x] No API, database, auth, migration or agent-boundary change is involved

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #366, merged `929b5f55` | ☑ |
| Implementation completed | `24e973c1` (feature), `1863927f` (compose), `7b6a874d` (review fix) | ☑ |
| Verification results | `03` → Results (backend 198/2754; retention 22; compose wiring 7; Jenkins PR-366 #4 SUCCESS) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Validate the env values at startup and log the effective cadence | self | Observability | fg-75 | in review (fg-75 #370) |
| D2 | Per-project retention overrides | fg-66 D1 | Operations | follow-up | open |

## Decisions needed from the user

*No decisions require user input; the defaults and bounds are pinned by
`fg-66`.*

## Completion gate

- [x] Every requirement is met
- [x] `03` Results has a dated, non-placeholder row
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial`
      traceability gaps
- [x] `status` is `done` only after the implementation PR is merged, and `pr` is set
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file

## Notes

Closes `fg-66` D4.
