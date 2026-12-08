/**
 * fg-122 (fg-121 D1): env-configurable limit for the manual merge-queue force
 * route. Startup validation in utils/envValidation.js rejects non-integer or
 * out-of-range values; the fallbacks here keep direct callers safe.
 */
const DEFAULTS = Object.freeze({
  maxRequests: 10,
  windowSeconds: 60,
});

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function mergeForceRateLimitConfig(env = process.env) {
  return {
    maxRequests: positiveInt(env.MERGE_FORCE_RATE_LIMIT, DEFAULTS.maxRequests),
    windowMs: positiveInt(
      env.MERGE_FORCE_RATE_WINDOW_SECONDS,
      DEFAULTS.windowSeconds
    ) * 1000,
  };
}

module.exports = { mergeForceRateLimitConfig, DEFAULTS };
