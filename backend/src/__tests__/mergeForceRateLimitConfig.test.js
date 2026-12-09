const {
  mergeForceRateLimitConfig,
  DEFAULTS,
  BOUNDS,
} = require('../config/mergeForceRateLimit');

describe('merge force rate limit config (fg-122)', () => {
  it('FG-122 FR1: defaults to 10 calls per 60 seconds', () => {
    expect(DEFAULTS).toEqual({ maxRequests: 10, windowSeconds: 60 });
    expect(BOUNDS).toEqual({
      maxRequests: { min: 1, max: 1000 },
      windowSeconds: { min: 1, max: 3600 },
    });
    expect(mergeForceRateLimitConfig({})).toEqual({
      maxRequests: 10,
      windowMs: 60000,
    });
  });

  it('FG-122 FR1: reads in-range env overrides', () => {
    expect(mergeForceRateLimitConfig({
      MERGE_FORCE_RATE_LIMIT: '25',
      MERGE_FORCE_RATE_WINDOW_SECONDS: '120',
    })).toEqual({ maxRequests: 25, windowMs: 120000 });

    expect(mergeForceRateLimitConfig({
      MERGE_FORCE_RATE_LIMIT: '1000',
      MERGE_FORCE_RATE_WINDOW_SECONDS: '3600',
    })).toEqual({ maxRequests: 1000, windowMs: 3600000 });

    expect(mergeForceRateLimitConfig({
      MERGE_FORCE_RATE_LIMIT: '1',
      MERGE_FORCE_RATE_WINDOW_SECONDS: '1',
    })).toEqual({ maxRequests: 1, windowMs: 1000 });
  });

  it('FG-122 FR1: falls back for out-of-range or non-integer values', () => {
    for (const [limit, window] of [
      ['1001', '60'],
      ['10', '3601'],
      ['2abc', '1.5'],
      ['1.5', '2abc'],
      ['0', '-5'],
      ['', ''],
      ['1e3', '6e1'],
    ]) {
      expect(mergeForceRateLimitConfig({
        MERGE_FORCE_RATE_LIMIT: limit,
        MERGE_FORCE_RATE_WINDOW_SECONDS: window,
      })).toEqual({ maxRequests: 10, windowMs: 60000 });
    }
  });

  it('FG-122 FR1: keeps a valid value when only the other one is invalid', () => {
    expect(mergeForceRateLimitConfig({
      MERGE_FORCE_RATE_LIMIT: '25',
      MERGE_FORCE_RATE_WINDOW_SECONDS: '3601',
    })).toEqual({ maxRequests: 25, windowMs: 60000 });
  });
});
