const { validateEnv, formatEnvErrors, requiredEnvVars, optionalEnvVars } = require('../utils/envValidation');

describe('BP-10: Environment Variable Validation', () => {
  let originalEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
  });

  afterEach(() => {
    Object.keys(process.env).forEach(key => delete process.env[key]);
    Object.assign(process.env, originalEnv);
  });

  describe('validateEnv', () => {
    it('should pass when all required env vars are present', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      const result = validateEnv();
      expect(result.valid).toBe(true);
      expect(result.missing).toEqual([]);
      expect(result.invalid).toEqual([]);
    });

    it('should report missing required env vars', () => {
      delete process.env.DATABASE_URL;
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      const result = validateEnv();
      expect(result.valid).toBe(false);
      expect(result.missing).toContain('DATABASE_URL');
    });

    it('should apply defaults to missing optional env vars', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      delete process.env.NODE_ENV;
      delete process.env.PORT;
      delete process.env.LOG_LEVEL;
      
      validateEnv();
      
      expect(process.env.NODE_ENV).toBe('development');
      expect(process.env.PORT).toBe('3001');
      expect(process.env.LOG_LEVEL).toBe('info');
    });

    it('should validate NODE_ENV valid values', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      process.env.NODE_ENV = 'invalid';
      
      const result = validateEnv();
      expect(result.valid).toBe(false);
      expect(result.invalid).toContainEqual(expect.objectContaining({
        key: 'NODE_ENV',
        expected: 'one of [development, test, production]',
      }));
    });

    it('should validate integer env vars', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      process.env.PORT = 'not-a-number';
      
      const result = validateEnv();
      expect(result.valid).toBe(false);
      expect(result.invalid).toContainEqual(expect.objectContaining({
        key: 'PORT',
        expected: 'a positive integer',
      }));
    });

    it('should normalize integer env vars to string', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      process.env.PORT = '8080';
      
      validateEnv();
      
      expect(process.env.PORT).toBe('8080');
    });

    it('should reject negative integer env vars', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      process.env.PORT = '-1';
      
      const result = validateEnv();
      expect(result.valid).toBe(false);
    });

    it('FG-81 FR1: rejects non-digit forms for every int env var', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      const intKeys = Object.entries(optionalEnvVars)
        .filter(([, config]) => config.type === 'int')
        .map(([key]) => key);
      expect(intKeys).toContain('GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD');

      for (const key of intKeys) {
        for (const bad of ['3abc', '3.5', '+3', '-3']) {
          process.env[key] = bad;
          const result = validateEnv();
          expect(result.valid).toBe(false);
          expect(result.invalid).toContainEqual(expect.objectContaining({ key }));
        }
        delete process.env[key];
      }
    });

    it('FG-81 FR1: trims and normalizes accepted digits', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      process.env.PORT = ' 008080 ';

      expect(validateEnv().valid).toBe(true);
      expect(process.env.PORT).toBe('8080');

      process.env.GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD = '0003';
      expect(validateEnv().valid).toBe(true);
      expect(process.env.GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD).toBe('3');
    });

    it('FG-81 NFR1: whitespace-only integer uses the default', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      process.env.PORT = '   ';

      expect(validateEnv().valid).toBe(true);
      expect(process.env.PORT).toBe('3001');
    });

    it('FG-106 FR1: rejects values above the per-key maximum (retires the global ceiling)', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      process.env.AUTH_LOCKOUT_WINDOW_MS = '86400001';

      const over = validateEnv();
      expect(over.valid).toBe(false);
      expect(over.invalid).toContainEqual(expect.objectContaining({
        key: 'AUTH_LOCKOUT_WINDOW_MS',
        expected: 'an integer between 1 and 86400000',
      }));

      process.env.AUTH_LOCKOUT_WINDOW_MS = '123456789012345678901234567890';
      expect(validateEnv().valid).toBe(false);

      process.env.AUTH_LOCKOUT_WINDOW_MS = '900000';
    });

    it('FG-106 FR1: accepts a zero-padded per-key boundary', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      process.env.AUTH_LOCKOUT_WINDOW_MS = '86400000';

      expect(validateEnv().valid).toBe(true);
      expect(process.env.AUTH_LOCKOUT_WINDOW_MS).toBe('86400000');

      process.env.AUTH_LOCKOUT_WINDOW_MS = '00086400000';
      expect(validateEnv().valid).toBe(true);
      expect(process.env.AUTH_LOCKOUT_WINDOW_MS).toBe('86400000');
    });

    it('FG-106 FR1: bounds every remaining int key', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

      const cases = [
        ['AUTH_LOCKOUT_ATTEMPTS', '10', '1', '1000'],
        ['AUTH_LOCKOUT_WINDOW_MS', '900000', '1', '86400000'],
        ['REQUEST_TIMEOUT_MS', '30000', '1000', '600000'],
        ['SLOW_REQUEST_THRESHOLD_MS', '5000', '1', '600000'],
        ['DATABASE_POOL_MAX', '20', '1', '1000'],
        ['DATABASE_IDLE_TIMEOUT_MS', '30000', '1', '3600000'],
        ['DATABASE_CONNECTION_TIMEOUT_MS', '5000', '1', '600000'],
        ['DATABASE_MAX_USES', '10000', '1', '1000000'],
        ['GIT_WEBHOOK_RECEIVED_STALE_SECONDS', '300', '0', '604800'],
        ['GIT_WEBHOOK_DELIVERY_RETENTION_DAYS', '90', '0', '36500'],
        ['MERGE_VERIFY_INTERVAL_SECONDS', '300', '0', '3600'],
        ['MERGE_FORCE_RATE_LIMIT', '10', '1', '1000'],
        ['MERGE_FORCE_RATE_WINDOW_SECONDS', '60', '1', '3600'],
      ];

      for (const [key, fallback, min, max] of cases) {
        delete process.env[key];
        expect(validateEnv().valid).toBe(true);
        expect(process.env[key]).toBe(fallback);

        process.env[key] = min;
        expect(validateEnv().valid).toBe(true);
        expect(process.env[key]).toBe(min);

        process.env[key] = max;
        expect(validateEnv().valid).toBe(true);
        expect(process.env[key]).toBe(max);

        if (min !== '0') {
          process.env[key] = String(Number(min) - 1);
          const tooLow = validateEnv();
          expect(tooLow.valid).toBe(false);
          expect(tooLow.invalid).toContainEqual(expect.objectContaining({
            key,
            expected: `an integer between ${min} and ${max}`,
          }));
        }

        process.env[key] = String(Number(max) + 1);
        const tooHigh = validateEnv();
        expect(tooHigh.valid).toBe(false);
        expect(tooHigh.invalid).toContainEqual(expect.objectContaining({
          key,
          expected: `an integer between ${min} and ${max}`,
        }));

        process.env[key] = fallback;
      }
    });

    it('FG-106 FR2: every int entry declares min and max', () => {
      const ints = Object.entries(optionalEnvVars).filter(([, config]) => config.type === 'int');
      expect(ints.length).toBeGreaterThan(20);
      expect(ints.filter(([, config]) => (
        typeof config.min !== 'number' || typeof config.max !== 'number'
      ))).toEqual([]);
      expect(ints.every(([, config]) => config.min <= config.max)).toBe(true);
    });

    it('FG-91 FR1: accepts inclusive bounds and rejects values outside them', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      const key = 'GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS';

      process.env[key] = '60';
      expect(validateEnv().valid).toBe(true);
      expect(process.env[key]).toBe('60');

      process.env[key] = '000604800';
      expect(validateEnv().valid).toBe(true);
      expect(process.env[key]).toBe('604800');

      process.env[key] = '30';
      const below = validateEnv();
      expect(below.valid).toBe(false);
      expect(below.invalid).toContainEqual(expect.objectContaining({
        key,
        expected: 'an integer between 60 and 604800',
      }));

      process.env[key] = '604801';
      const above = validateEnv();
      expect(above.valid).toBe(false);
      expect(above.invalid).toContainEqual(expect.objectContaining({
        key,
        expected: 'an integer between 60 and 604800',
      }));

      process.env[key] = '123456789012345678901234567890';
      const huge = validateEnv();
      expect(huge.valid).toBe(false);
      expect(huge.invalid).toContainEqual(expect.objectContaining({
        key,
        expected: 'an integer between 60 and 604800',
      }));

      process.env[key] = '21600';
    });

    it('FG-91 FR2: validates the documented bounds of the git webhook and merge keys', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

      const cases = [
        ['PORT', '3001', '1', '65535'],
        ['TOKEN_EXPIRY_MINUTES', '30', '1', '10080'],
        ['GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS', '21600', '60', '604800'],
        ['GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE', '1000', '1', '1000'],
        ['GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES', '20', '1', '20'],
        ['GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD', '3', '1', '100'],
        ['GIT_WEBHOOK_SECRET_GRACE_SECONDS', '86400', '0', '2592000'],
        ['MERGE_QUEUE_MAX_ATTEMPTS', '3', '1', '10'],
        ['MERGE_QUEUE_RETRY_BASE_SECONDS', '60', '5', '3600'],
        ['MERGE_UPDATE_POLL_ATTEMPTS', '3', '1', '10'],
        ['MERGE_UPDATE_POLL_SECONDS', '2', '1', '10'],
      ];

      for (const [key, fallback, min, max] of cases) {
        delete process.env[key];
        expect(validateEnv().valid).toBe(true);
        expect(process.env[key]).toBe(fallback);

        process.env[key] = min;
        expect(validateEnv().valid).toBe(true);
        expect(process.env[key]).toBe(min);

        process.env[key] = max;
        expect(validateEnv().valid).toBe(true);
        expect(process.env[key]).toBe(max);

        if (min !== '0') {
          process.env[key] = String(Number(min) - 1);
          const tooLow = validateEnv();
          expect(tooLow.valid).toBe(false);
          expect(tooLow.invalid).toContainEqual(expect.objectContaining({
            key,
            expected: `an integer between ${min} and ${max}`,
          }));
        }

        process.env[key] = String(Number(max) + 1);
        const tooHigh = validateEnv();
        expect(tooHigh.valid).toBe(false);
        expect(tooHigh.invalid).toContainEqual(expect.objectContaining({
          key,
          expected: `an integer between ${min} and ${max}`,
        }));

        process.env[key] = fallback;
      }
    });

    it('FG-91 FR2: the merge poll vars reject trailing text', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

      for (const key of ['MERGE_UPDATE_POLL_ATTEMPTS', 'MERGE_UPDATE_POLL_SECONDS']) {
        process.env[key] = '3abc';
        const malformed = validateEnv();
        expect(malformed.valid).toBe(false);
        expect(malformed.invalid).toContainEqual(expect.objectContaining({
          key,
          expected: 'a positive integer',
        }));
        process.env[key] = key.endsWith('ATTEMPTS') ? '3' : '2';
      }
    });

    it('FG-101 FR1: bounds the remaining backend ranges', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

      const cases = [
        ['GITHUB_TOKEN_TTL_SECONDS', '3600', '60', '3600'],
        ['MERGE_VERIFY_POLL_SECONDS', '15', '5', '300'],
        ['MERGE_VERIFY_MAX_BATCHES', '5', '1', '20'],
        ['MERGE_QUEUE_LEASE_SECONDS', '900', '30', '86400'],
      ];

      for (const [key, fallback, min, max] of cases) {
        delete process.env[key];
        expect(validateEnv().valid).toBe(true);
        expect(process.env[key]).toBe(fallback);

        process.env[key] = min;
        expect(validateEnv().valid).toBe(true);
        process.env[key] = max;
        expect(validateEnv().valid).toBe(true);

        process.env[key] = String(Number(min) - 1);
        const tooLow = validateEnv();
        expect(tooLow.valid).toBe(false);
        expect(tooLow.invalid).toContainEqual(expect.objectContaining({
          key,
          expected: `an integer between ${min} and ${max}`,
        }));

        process.env[key] = String(Number(max) + 1);
        const tooHigh = validateEnv();
        expect(tooHigh.valid).toBe(false);
        expect(tooHigh.invalid).toContainEqual(expect.objectContaining({
          key,
          expected: `an integer between ${min} and ${max}`,
        }));

        process.env[key] = fallback;
      }
    });

    it('FG-101 FR2: allows 0 or a 10-3600 merge-queue interval', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      const key = 'MERGE_QUEUE_INTERVAL_SECONDS';

      delete process.env[key];
      expect(validateEnv().valid).toBe(true);
      expect(process.env[key]).toBe('0');

      for (const value of ['0', '10', '3600']) {
        process.env[key] = value;
        expect(validateEnv().valid).toBe(true);
        expect(process.env[key]).toBe(value);
      }

      process.env[key] = '00010';
      expect(validateEnv().valid).toBe(true);
      expect(process.env[key]).toBe('10');

      for (const value of ['9', '3601']) {
        process.env[key] = value;
        const result = validateEnv();
        expect(result.valid).toBe(false);
        expect(result.invalid).toContainEqual(expect.objectContaining({
          key,
          expected: '0 or an integer between 10 and 3600',
        }));
      }

      process.env[key] = '0';
    });

    it('FG-105 FR1: defaults and bounds the secret-cleanup interval', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      const key = 'GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS';

      delete process.env[key];
      expect(validateEnv().valid).toBe(true);
      expect(process.env[key]).toBe('86400');

      for (const value of ['60', '604800']) {
        process.env[key] = value;
        expect(validateEnv().valid).toBe(true);
        expect(process.env[key]).toBe(value);
      }

      for (const value of ['59', '604801']) {
        process.env[key] = value;
        const result = validateEnv();
        expect(result.valid).toBe(false);
        expect(result.invalid).toContainEqual(expect.objectContaining({
          key,
          expected: 'an integer between 60 and 604800',
        }));
      }

      process.env[key] = '86400';
    });

    it('FG-117 FR1: defaults and bounds the cleanup batch settings', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

      const cases = [
        ['GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE', '1000', '1', '1000'],
        ['GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES', '20', '1', '20'],
      ];

      for (const [key, fallback, min, max] of cases) {
        delete process.env[key];
        expect(validateEnv().valid).toBe(true);
        expect(process.env[key]).toBe(fallback);

        for (const value of [min, max]) {
          process.env[key] = value;
          expect(validateEnv().valid).toBe(true);
          expect(process.env[key]).toBe(value);
        }

        for (const value of [String(Number(min) - 1), String(Number(max) + 1)]) {
          process.env[key] = value;
          const result = validateEnv();
          expect(result.valid).toBe(false);
          expect(result.invalid).toContainEqual(expect.objectContaining({
            key,
            expected: `an integer between ${min} and ${max}`,
          }));
        }

        process.env[key] = fallback;
      }
    });

    it('FG-83 FR1: strips leading zeros textually and keeps zero', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

      // GIT_WEBHOOK_RECEIVED_STALE_SECONDS uses min 0, so 0 is representable.
      process.env.GIT_WEBHOOK_RECEIVED_STALE_SECONDS = '0000';
      expect(validateEnv().valid).toBe(true);
      expect(process.env.GIT_WEBHOOK_RECEIVED_STALE_SECONDS).toBe('0');

      process.env.GIT_WEBHOOK_RECEIVED_STALE_SECONDS = ' 0008080 ';
      expect(validateEnv().valid).toBe(true);
      expect(process.env.GIT_WEBHOOK_RECEIVED_STALE_SECONDS).toBe('8080');
    });

    it('should normalize a valid GIT_WEBHOOKS_ENABLED flag and reject a typo', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

      process.env.GIT_WEBHOOKS_ENABLED = 'TRUE';
      expect(validateEnv().valid).toBe(true);
      expect(process.env.GIT_WEBHOOKS_ENABLED).toBe('true');

      process.env.GIT_WEBHOOKS_ENABLED = 'maybe';
      const result = validateEnv();
      expect(result.valid).toBe(false);
      expect(result.invalid).toContainEqual(expect.objectContaining({
        key: 'GIT_WEBHOOKS_ENABLED',
      }));
    });

    it('should validate GIT_WEBHOOK_BASE_URL as an absolute http(s) URL', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

      process.env.GIT_WEBHOOK_BASE_URL = 'https://hooks.example.com';
      expect(validateEnv().valid).toBe(true);

      process.env.GIT_WEBHOOK_BASE_URL = 'hooks.example.com';
      const result = validateEnv();
      expect(result.valid).toBe(false);
      expect(result.invalid).toContainEqual(expect.objectContaining({
        key: 'GIT_WEBHOOK_BASE_URL',
      }));
    });

    it('should default and validate GIT_WEBHOOK_DELIVERY_RETENTION_DAYS', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      delete process.env.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS;

      expect(validateEnv().valid).toBe(true);
      expect(process.env.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS).toBe('90');

      process.env.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS = '0';
      expect(validateEnv().valid).toBe(true);

      process.env.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS = '-1';
      const result = validateEnv();
      expect(result.valid).toBe(false);
      expect(result.invalid).toContainEqual(expect.objectContaining({
        key: 'GIT_WEBHOOK_DELIVERY_RETENTION_DAYS',
      }));
    });

    it('should default and validate GIT_WEBHOOK_SECRET_GRACE_SECONDS', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      delete process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS;

      expect(validateEnv().valid).toBe(true);
      expect(process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS).toBe('86400');

      process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS = '0';
      expect(validateEnv().valid).toBe(true);

      process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS = '-1';
      const result = validateEnv();
      expect(result.valid).toBe(false);
      expect(result.invalid).toContainEqual(expect.objectContaining({
        key: 'GIT_WEBHOOK_SECRET_GRACE_SECONDS',
      }));
    });

    it('FG-75 FR1: defaults and validates the retention tuning vars', () => {
      const keys = [
        'GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS',
        'GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE',
        'GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES',
      ];
      const defaults = ['21600', '1000', '20'];
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      keys.forEach((key) => delete process.env[key]);

      expect(validateEnv().valid).toBe(true);
      keys.forEach((key, index) => expect(process.env[key]).toBe(defaults[index]));

      ['600', '250', '5'].forEach((value, index) => {
        process.env[keys[index]] = value;
      });
      expect(validateEnv().valid).toBe(true);

      for (const [index, key] of keys.entries()) {
        process.env[key] = 'abc';
        const result = validateEnv();
        expect(result.valid).toBe(false);
        expect(result.invalid).toContainEqual(expect.objectContaining({ key }));
        process.env[key] = ['600', '250', '5'][index];
      }

      for (const [index, key] of keys.entries()) {
        process.env[key] = '-1';
        const result = validateEnv();
        expect(result.valid).toBe(false);
        expect(result.invalid).toContainEqual(expect.objectContaining({ key }));
        process.env[key] = ['600', '250', '5'][index];
      }
    });

    it('FG-79 FR1: defaults and validates the retention alert threshold', () => {
      const key = 'GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD';
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      delete process.env[key];

      expect(validateEnv().valid).toBe(true);
      expect(process.env[key]).toBe('3');

      process.env[key] = '10';
      expect(validateEnv().valid).toBe(true);

      process.env[key] = '-1';
      const negative = validateEnv();
      expect(negative.valid).toBe(false);
      expect(negative.invalid).toContainEqual(expect.objectContaining({ key }));

      process.env[key] = 'abc';
      const malformed = validateEnv();
      expect(malformed.valid).toBe(false);
      expect(malformed.invalid).toContainEqual(expect.objectContaining({ key }));
    });

    it('should accept valid LOG_LEVEL values', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      process.env.LOG_LEVEL = 'debug';
      
      const result = validateEnv();
      expect(result.valid).toBe(true);
    });

    it('should reject JWT_SECRET shorter than 32 characters', () => {
      process.env.JWT_SECRET = 'short';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      
      const result = validateEnv();
      expect(result.valid).toBe(false);
      expect(result.invalid).toContainEqual(expect.objectContaining({
        key: 'JWT_SECRET',
        expected: 'at least 32 characters',
      }));
    });

    it('should reject ENCRYPTION_KEY with invalid format', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = 'not-valid-hex';
      
      const result = validateEnv();
      expect(result.valid).toBe(false);
      expect(result.invalid).toContainEqual(expect.objectContaining({
        key: 'ENCRYPTION_KEY',
        expected: '64 hexadecimal characters (256-bit key)',
      }));
    });

    it('should accept valid ENCRYPTION_KEY format', () => {
      process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars-long';
      process.env.DATABASE_URL = 'postgresql://localhost/test';
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      
      const result = validateEnv();
      expect(result.valid).toBe(true);
    });
  });

  describe('formatEnvErrors', () => {
    it('should format missing env var errors', () => {
      const errors = {
        missing: ['JWT_SECRET', 'DATABASE_URL'],
        invalid: [],
        valid: false,
      };
      const formatted = formatEnvErrors(errors);
      expect(formatted).toContain('Missing required environment variables');
      expect(formatted).toContain('JWT_SECRET');
      expect(formatted).toContain('DATABASE_URL');
    });

    it('should format invalid env var errors', () => {
      const errors = {
        missing: [],
        invalid: [{ key: 'PORT', value: 'abc', expected: 'a positive integer' }],
        valid: false,
      };
      const formatted = formatEnvErrors(errors);
      expect(formatted).toContain('Invalid environment variable values');
      expect(formatted).toContain('PORT=abc');
    });

    it('should format both missing and invalid errors', () => {
      const errors = {
        missing: ['JWT_SECRET'],
        invalid: [{ key: 'NODE_ENV', value: 'invalid', expected: 'one of [development, test, production]' }],
        valid: false,
      };
      const formatted = formatEnvErrors(errors);
      expect(formatted).toContain('Missing required environment variables');
      expect(formatted).toContain('Invalid environment variable values');
    });
  });

  describe('exports', () => {
    it('should export requiredEnvVars', () => {
      expect(Array.isArray(requiredEnvVars)).toBe(true);
      expect(requiredEnvVars.length).toBeGreaterThan(0);
    });

    it('should export optionalEnvVars', () => {
      expect(typeof optionalEnvVars).toBe('object');
      expect(Object.keys(optionalEnvVars).length).toBeGreaterThan(0);
    });

    it('should export validateEnv function', () => {
      expect(typeof validateEnv).toBe('function');
    });

    it('should export formatEnvErrors function', () => {
      expect(typeof formatEnvErrors).toBe('function');
    });
  });
});
