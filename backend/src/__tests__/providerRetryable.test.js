const { isRetryableStatus } = require('../providers/retryable');

describe('fg-111 provider retry classification', () => {
  it('FG-111 FR1: retries timeout, throttle, rate-limit and 5xx statuses', () => {
    for (const status of [408, 425, 429, 500, 502, 503, 504]) {
      expect(isRetryableStatus(status)).toBe(true);
    }
    expect(isRetryableStatus(403, 'API rate limit exceeded for installation')).toBe(true);
  });

  it('FG-111 FR1: keeps client, auth, not-found and conflict errors terminal', () => {
    for (const status of [400, 401, 403, 404, 409, 422]) {
      expect(isRetryableStatus(status)).toBe(false);
    }
    expect(isRetryableStatus(403, 'Resource not accessible by integration')).toBe(false);
    expect(isRetryableStatus(null)).toBe(false);
  });
});
