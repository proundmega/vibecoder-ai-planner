-- Rollback: 089_free_model_pricing.sql
DELETE FROM model_prices
 WHERE model = 'subq-savant-1.4-free'
   AND effective_from = TIMESTAMPTZ '2026-12-17T00:00:00Z';
