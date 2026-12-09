/**
 * fg-122 (fg-121 D1): env-configurable limit for the manual merge-queue force
 * route. Startup validation in utils/envValidation.js owns the production
 * check; this helper re-applies the same strict digit syntax and bounds so a
 * direct caller cannot bypass them.
 */
const DEFAULTS = Object.freeze({
  maxRequests: 10,
  windowSeconds: 60,
});

const BOUNDS = Object.freeze({
  maxRequests: Object.freeze({ min: 1, max: 1000 }),
  windowSeconds: Object.freeze({ min: 1, max: 3600 }),
});

function boundedInt(value, fallback, bounds) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  if (!/^\d+$/.test(text)) return fallback;
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed)
      || parsed < bounds.min
      || parsed > bounds.max) {
    return fallback;
  }
  return parsed;
}

function mergeForceRateLimitConfig(env = process.env) {
  return {
    maxRequests: boundedInt(
      env.MERGE_FORCE_RATE_LIMIT,
      DEFAULTS.maxRequests,
      BOUNDS.maxRequests
    ),
    windowMs: boundedInt(
      env.MERGE_FORCE_RATE_WINDOW_SECONDS,
      DEFAULTS.windowSeconds,
      BOUNDS.windowSeconds
    ) * 1000,
  };
}

module.exports = { mergeForceRateLimitConfig, DEFAULTS, BOUNDS };
