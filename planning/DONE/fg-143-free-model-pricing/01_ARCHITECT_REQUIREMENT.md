# 01 — Requirements (fg-143)

## Problem

`model_prices` seeds historical and paid prices in migration 052 but has no
entry for `subq-savant-1.4-free`. `HarnessBudgetService.getModelPrices` uses the
`default` row for unknown models, so tokens on the free route accrue cost and
can trip budgets. Historical migrations must not be edited for already-applied
deployments.

## Goals and non-goals

**Goals:** add an additive migration and rollback that inserts a zero-price row
for `subq-savant-1.4-free`, preserving historical rows, and update sample/docs
references to the current free model.

**Non-goals:** changing pricing lookup algorithm, removing `beam-free` history,
adding automatic model discovery pricing, or adding price-fallback telemetry
(`00` D1).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | `subq-savant-1.4-free` is free/zero-cost under the provider tier. | Budget estimates would be wrong; update price row. | Provider response/live run and owner confirmation. | open |
| A2 | Migration 089 is the next free additive number after 088. | Renumbering/conflict with another migration. | `apply.js` registry order and migration test. | open |
| A3 | Pricing lookup selects the newest effective row by model. | Historical/duplicate prices could affect calculations. | Existing price lookup tests + real-PG migration test. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Add `089_free_model_pricing.sql` + `_rollback.sql`, registered after 088, inserting `subq-savant-1.4-free` with zero input/output/cached prices and a fixed effective date; insert is idempotent and leaves `beam-free`/other rows untouched. | Real-PG migration test asserts row values, idempotent re-apply, rollback removes only the new row, and registration order. |
| FR2 | Pricing a run/usage for `subq-savant-1.4-free` returns zero cost while an unknown model still uses the default price fallback. | Backend unit test using `HarnessBudgetService`/usage pricing asserts zero for the new model and non-zero default fallback for an unknown model. |
| FR3 | `.env.example` and `agent/.env.example` document `subq-savant-1.4-free` as the current free-route example; no tracked non-test default config or active default code keeps `beam-free` active. | Docs assertion test reads both env examples, confirms `subq-savant-1.4-free` is present and no active default selects `beam-free` (historical migration 052 and test fixtures excluded). |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Migration is additive, idempotent and reversible without touching existing rows or tables. | Real-PG apply/re-apply/rollback test and SQL inspection. |
| NFR2 | No pricing logic hard-codes the gateway free model; unknown-model fallback behavior remains unchanged. | Existing `harnessBudgetService` tests and new unknown-model test pass. |

## In scope

- Additive migration 089 + rollback + registration in `apply.js`.
- Pricing/usage tests and documentation/env examples.
- Live usage-cost recheck in the pilot database if in scope for verification.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | None. | — |
| Database/migrations | Add one `model_prices` row; rollback deletes only that row. | `089_free_model_pricing.sql`, migration tests |
| Frontend | None (free model can appear in policy values). | Existing policy UI tests |
| Agent/harness | Token/cost accounting treats the free route as zero cost. | `HarnessBudgetService` tests |
| Permissions/auth | None. | — |
| Background jobs/external calls | Budget quota/daily spend calculations stop charging the free model. | Budget service tests |
| Downstream tickets | Supports `fg-140` live/pilot runs and any budget policy referencing the new free model. | Cross-reference only |
| Rollback | Run `089_*_rollback.sql`; pricing for the new model falls back to default until re-applied. | Migration rollback test |

## Out of scope

- Price-fallback alerting (`00` D1), provider billing integration, and editing
  historical migration 052.

## Dependencies

- Depends on: `fg-38`, `fg-113`, `fg-140`.
- Blocks: reliable free-model budget accounting in follow-up live drills (`fg-149`).
