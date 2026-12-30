# 02 — Design (fg-143)

## Current state

`052_harness_budgets.sql` seeds `beam-free`, `free`, paid models and `default`
in `model_prices`. `HarnessBudgetService.getModelPrices` loads explicit rows and
fills missing requested models from the `default` row. The new free model has no
row, so live harness usage recorded a cost using default prices.
`agent/.env.example` still shows `opencode-go/beam-free` as its example model,
while `.env.example` has no free-model example yet.

## Design

- Add `backend/src/migrations/089_free_model_pricing.sql`:
  `INSERT INTO model_prices (model, input_per_million, output_per_million,
  cached_per_million, effective_from) VALUES ('subq-savant-1.4-free', 0, 0, 0,
  TIMESTAMPTZ '2026-12-17T00:00:00Z') ON CONFLICT (model, effective_from) DO NOTHING;`
- Rollback deletes only that model/effective_from row. Register after
  `088_ci_jenkins.sql` in `apply.js`.
- Update `.env.example` and `agent/.env.example` to document
  `subq-savant-1.4-free` as the current free-route example; do not rewrite
  historical planning evidence, historical migration `052` or test fixtures.
- Add tests for migration registration, apply/rollback/idempotence, model price
  resolution, unknown-model fallback and env-example documentation assertions.

## Failure modes and recovery

| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Migration applied twice | Duplicate key or repeat dry-run | `ON CONFLICT DO NOTHING`; real-PG re-apply test | None |
| Model name typo/mismatch | Pricing still falls back to default | Unit test asserts exact name and zero price; run log shows cost | Correct model config and migration row |
| Rollback removes wrong row | Migration test inspects remaining rows | Rollback predicates match `model` and `effective_from` only | Re-apply migration after fixing |

## Security considerations

- Migration contains only public model metadata and zero prices; no credentials.
- No change to provider credential storage or network boundaries.
- Documentation/env examples must not include API keys or provider secrets.

## Rollout

Apply migration in staging/pilot, verify `model_prices` row and zero-cost new
usage, then deploy to production with normal migration flow. Rollback by running
089 rollback only if the row must be removed; older usage rows retain their
recorded cost.
