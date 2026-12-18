-- Migration: 089_free_model_pricing.sql
-- fg-143: zero-cost pricing for the current OpenCode Go free route. Additive
-- only; historical model_prices rows stay untouched.

INSERT INTO model_prices
  (model, input_per_million, output_per_million, cached_per_million, effective_from)
VALUES
  ('subq-savant-1.4-free', 0, 0, 0, TIMESTAMPTZ '2026-12-17T00:00:00Z')
ON CONFLICT (model, effective_from) DO NOTHING;
