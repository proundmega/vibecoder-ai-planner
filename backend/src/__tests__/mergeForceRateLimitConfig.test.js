const {
  mergeForceRateLimitConfig,
  DEFAULTS,
} = require('../config/mergeForceRateLimit');

describe('merge force rate limit config (fg-122)', () => {
  it('FG-122 FR1: defaults to 10 calls per 60 seconds', () => {
    expect(DEFAULTS).toEqual({ maxRequests: 10, windowSeconds: 60 });
    expect(mergeForceRateLimitConfig({})).toEqual({
      maxRequests: 10,
      windowMs: 60000,
    });
  });

  it('FG-122 FR1: reads the env overrides', () => {
    expect(mergeForceRateLimitConfig({
      MERGE_FORCE_RATE_LIMIT: '25',
      MERGE_FORCE_RATE_WINDOW_SECONDS: '120',
    })).toEqual({ maxRequests: 25, windowMs: 120000 });
  });

  it('FG-122 FR1: falls back for zero, negative or non-numeric values', () => {
    for (const value of ['0', '-5', 'abc']) {
      expect(mergeForceRateLimitConfig({
        MERGE_FORCE_RATE_LIMIT: value,
        MERGE_FORCE_RATE_WINDOW_SECONDS: value,
      })).toEqual({ maxRequests: 10, windowMs: 60000 });
    }
  });
});
