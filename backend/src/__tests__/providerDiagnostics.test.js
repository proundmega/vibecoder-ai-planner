const {
  MAX_DIAGNOSTIC_CHARS,
  providerFailureMessage,
  extractProviderErrorMessage,
  extractProviderErrorCode,
  sanitizeProviderDetail,
  parseRetryAfterSeconds,
} = require('../utils/providerDiagnostics');

describe('provider failure diagnostics', () => {
  it('surfaces sanitized 402 detail and provider code', () => {
    const apiKey = 'custom-secret-key-9988';
    const message = providerFailureMessage({
      status: 402,
      apiKey,
      body: {
        error: {
          message: `Insufficient balance for ${apiKey}. Top up the account.`,
          code: 'insufficient_quota',
        },
      },
    });

    expect(message).toBe(
      'Provider returned 402: Insufficient balance for [REDACTED]. Top up the account.; code=insufficient_quota'
    );
    expect(message).not.toContain(apiKey);
  });

  it('adds Retry-After seconds and HTTP-date hints for 429 responses', () => {
    const headers = { get: (name) => (name.toLowerCase() === 'retry-after' ? '45' : null) };
    expect(providerFailureMessage({
      status: 429,
      headers,
      body: { error: { message: 'Rate limit reached', type: 'rate_limit_error' } },
    })).toBe(
      'Provider returned 429: Rate limit reached; code=rate_limit_error; retry after 45s'
    );

    const now = Date.UTC(2026, 11, 24, 12, 0, 0);
    const dateHeaders = {
      get: (name) => (name.toLowerCase() === 'retry-after' ? 'Thu, 24 Dec 2026 12:01:30 GMT' : null),
    };
    expect(providerFailureMessage({
      status: 429,
      headers: dateHeaders,
      body: {},
      now,
    })).toBe('Provider returned 429: retry after 90s');
  });

  it('supports x-ratelimit-reset epoch seconds', () => {
    const now = 1_800_000_000_000;
    const headers = {
      get: (name) => (name.toLowerCase() === 'x-ratelimit-reset' ? '1800000042' : null),
    };
    expect(providerFailureMessage({
      status: 429,
      headers,
      body: { raw: 'slow down' },
      now,
    })).toBe('Provider returned 429: slow down; retry after 42s');
  });

  it('keeps other statuses generic so arbitrary bodies are not surfaced', () => {
    expect(providerFailureMessage({
      status: 500,
      body: { error: { message: 'internal stack trace with sk-abcdefghijklmnopqrstuvwxyz' } },
    })).toBe('Provider returned 500');
  });

  it('strips control characters, redacts secrets and bounds long detail', () => {
    expect(sanitizeProviderDetail(
      'Oops\n\t api_key=sk-abcdefghijklmnopqrstuvwxyz',
      'key-does-not-appear'
    )).toBe('Oops api_key=[REDACTED]');

    const detail = sanitizeProviderDetail(`Oops\n\t${'x'.repeat(500)}`, 'key-does-not-appear');
    expect(detail).toMatch(/^Oops x+\.\.\.$/);
    expect(detail.length).toBeLessThanOrEqual(MAX_DIAGNOSTIC_CHARS);
  });

  it('extracts nested error fields and ignores a generic error type', () => {
    expect(extractProviderErrorMessage({ error: { message: 'Nope' } })).toBe('Nope');
    expect(extractProviderErrorMessage({ error: 'plain' })).toBe('plain');
    expect(extractProviderErrorMessage({ message: 'top level' })).toBe('top level');
    expect(extractProviderErrorCode({ error: { code: 'quota', type: 'billing' } })).toBe('quota');
    expect(extractProviderErrorCode({ type: 'error', error: { type: 'rate_limit_error' } }))
      .toBe('rate_limit_error');
    expect(extractProviderErrorMessage({})).toBeNull();
    expect(parseRetryAfterSeconds('not-a-date')).toBeNull();
  });
});
