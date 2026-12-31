const logger = require('./logger');

const requiredEnvVars = [
  { key: 'JWT_SECRET', description: 'JWT signing secret (min 32 chars)' },
  { key: 'DATABASE_URL', description: 'PostgreSQL connection string' },
  { key: 'ENCRYPTION_KEY', description: 'AES-256 encryption key (64 hex chars)' },
];

const productionRequiredEnvVars = [
  { key: 'REDIS_URL', description: 'Redis connection string' },
];

const optionalEnvVars = {
  NODE_ENV: { validValues: ['development', 'test', 'production'], default: 'development' },
  PORT: { type: 'int', default: 3001, min: 1, max: 65535 },
  LOG_LEVEL: { validValues: ['error', 'warn', 'info', 'debug'], default: 'info' },
  TOKEN_EXPIRY_MINUTES: { type: 'int', default: 30, min: 1, max: 10080 },
  AUTH_LOCKOUT_ATTEMPTS: { type: 'int', default: 10, min: 1, max: 1000 },
  AUTH_LOCKOUT_WINDOW_MS: { type: 'int', default: 900000, min: 1, max: 86400000 },
  REQUEST_TIMEOUT_MS: { type: 'int', default: 30000, min: 1000, max: 600000 },
  SLOW_REQUEST_THRESHOLD_MS: { type: 'int', default: 5000, min: 1, max: 600000 },
  ALLOWED_ORIGINS: { type: 'string', default: 'http://localhost:3000,http://localhost:3002' },
  DATABASE_POOL_MAX: { type: 'int', default: 20, min: 1, max: 1000 },
  DATABASE_IDLE_TIMEOUT_MS: { type: 'int', default: 30000, min: 1, max: 3600000 },
  DATABASE_CONNECTION_TIMEOUT_MS: { type: 'int', default: 5000, min: 1, max: 600000 },
  DATABASE_MAX_USES: { type: 'int', default: 10000, min: 1, max: 1000000 },
  LOG_AGGREGATION_URL: { type: 'string', default: '' },
  LOG_AGGREGATION_API_KEY: { type: 'string', default: '' },
  LOG_AGGREGATION_SOURCE: { type: 'string', default: 'vibecode-api' },
  GIT_WEBHOOK_RECEIVED_STALE_SECONDS: { type: 'int', default: 300, min: 0, max: 604800 },
  GIT_WEBHOOK_DELIVERY_RETENTION_DAYS: { type: 'int', default: 90, min: 0, max: 36500 },
  GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS: { type: 'int', default: 21600, min: 60, max: 604800 },
  GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE: { type: 'int', default: 1000, min: 1, max: 1000 },
  GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES: { type: 'int', default: 20, min: 1, max: 20 },
  GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD: { type: 'int', default: 3, min: 1, max: 100 },
  // fg-167 artifact retention worker: 0 disables the loop, otherwise 60s..7d.
  ARTIFACT_RETENTION_INTERVAL_SECONDS: { type: 'int', default: 21600, min: 0, max: 604800, minNonZero: 60 },
  ARTIFACT_RETENTION_BATCH_SIZE: { type: 'int', default: 500, min: 1, max: 1000 },
  ARTIFACT_RETENTION_MAX_BATCHES: { type: 'int', default: 20, min: 1, max: 100 },
  ARTIFACT_RETENTION_MAX_PROJECTS: { type: 'int', default: 100, min: 1, max: 1000 },
  GIT_WEBHOOK_SECRET_GRACE_SECONDS: { type: 'int', default: 86400, min: 0, max: 2592000 },
  GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS: { type: 'int', default: 86400, min: 60, max: 604800 },
  GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE: { type: 'int', default: 1000, min: 1, max: 1000 },
  GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES: { type: 'int', default: 20, min: 1, max: 20 },
  REPO_PROFILE_EVENT_RETENTION_DAYS: { type: 'int', default: 365, min: 0, max: 3650 },
  REPO_PROFILE_EVENT_RETENTION_INTERVAL_SECONDS: { type: 'int', default: 21600, min: 60, max: 604800 },
  REPO_PROFILE_EVENT_RETENTION_BATCH_SIZE: { type: 'int', default: 1000, min: 1, max: 1000 },
  REPO_PROFILE_EVENT_RETENTION_MAX_BATCHES: { type: 'int', default: 20, min: 1, max: 20 },
  MERGE_QUEUE_MAX_ATTEMPTS: { type: 'int', default: 3, min: 1, max: 10 },
  MERGE_QUEUE_RETRY_BASE_SECONDS: { type: 'int', default: 60, min: 5, max: 3600 },
  MERGE_UPDATE_POLL_ATTEMPTS: { type: 'int', default: 3, min: 1, max: 10 },
  MERGE_UPDATE_POLL_SECONDS: { type: 'int', default: 2, min: 1, max: 10 },
  MERGE_VERIFY_INTERVAL_SECONDS: { type: 'int', default: 300, min: 0, max: 3600 },
  MERGE_VERIFY_POLL_SECONDS: { type: 'int', default: 15, min: 5, max: 300 },
  MERGE_VERIFY_MAX_BATCHES: { type: 'int', default: 5, min: 1, max: 20 },
  MERGE_QUEUE_LEASE_SECONDS: { type: 'int', default: 900, min: 30, max: 86400 },
  // 0 disables the worker; any other value is the 10–3600 second cadence.
  MERGE_QUEUE_INTERVAL_SECONDS: { type: 'int', default: 0, min: 0, max: 3600, minNonZero: 10 },
  MERGE_FORCE_RATE_LIMIT: { type: 'int', default: 10, min: 1, max: 1000 },
  MERGE_FORCE_RATE_WINDOW_SECONDS: { type: 'int', default: 60, min: 1, max: 3600 },
  GITHUB_TOKEN_TTL_SECONDS: { type: 'int', default: 3600, min: 60, max: 3600 },
  // fg-182 planning co-authoring bounds (offline-provider behavior is unchanged).
  INTAKE_REFINE_MAX_TURNS: { type: 'int', default: 5, min: 1, max: 10 },
  INTAKE_REFINE_MAX_OUTPUT_TOKENS: { type: 'int', default: 4096, min: 128, max: 8192 },
  INTAKE_REFINE_MAX_PROMPT_CHARS: { type: 'int', default: 60000, min: 1000, max: 120000 },
  INTAKE_REFINE_STALE_GENERATING_SECONDS: { type: 'int', default: 300, min: 30, max: 3600 },
  PLANNING_DRAFT_MAX_OUTPUT_TOKENS: { type: 'int', default: 4096, min: 128, max: 8192 },
  PLANNING_DRAFT_MAX_CONTENT_CHARS: { type: 'int', default: 20000, min: 500, max: 50000 },
  PLANNING_DRAFT_MAX_PROMPT_CHARS: { type: 'int', default: 60000, min: 1000, max: 120000 },
};

const WEBHOOK_FLAGS = new Set(['true', '1', 'yes', 'on', 'false', '0', 'no', 'off']);

// fg-91: compare normalized digit strings so a long value cannot be rounded
// before its per-key bound is checked.
function compareDigits(left, right) {
  const a = String(left);
  const b = String(right);
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function integerBoundsError(config) {
  // fg-101: a zero-or-range key has a distinct disabled value.
  if (config.minNonZero !== undefined) {
    return `0 or an integer between ${config.minNonZero} and ${config.max}`;
  }
  // fg-106: the invariant test keeps every int key bounded, so the partial
  // min-only/max-only branches are unreachable.
  return `an integer between ${config.min} and ${config.max}`;
}

function validateEnv() {
  const missing = [];
  const invalid = [];

  for (const { key, description: _description } of requiredEnvVars) {
    if (!process.env[key]) {
      missing.push(key);
    }
  }

  for (const [key, config] of Object.entries(optionalEnvVars)) {
    const value = process.env[key];
    if (value === undefined || value === '') {
      process.env[key] = config.default;
      continue;
    }

    if (config.validValues && !config.validValues.includes(value)) {
      invalid.push({
        key,
        value,
        expected: `one of [${config.validValues.join(', ')}]`,
      });
    }

    if (config.type === 'int') {
      // fg-81: only plain digits. parseInt would accept `3abc` as 3 and
      // truncate `3.5`, hiding a typo until the value is used.
      const trimmed = String(value).trim();
      if (trimmed === '') {
        process.env[key] = config.default;
        continue;
      }
      if (!/^\d+$/.test(trimmed)) {
        invalid.push({
          key,
          value,
          expected: 'a positive integer',
        });
      } else {
        // fg-83: strip leading zeros textually so a long value keeps its
        // digits instead of becoming `1e+21`/`Infinity` through Number().
        const digits = trimmed.replace(/^0+(?=\d)/, '');
        const boundsError = integerBoundsError(config);
        const zeroAllowed = config.minNonZero !== undefined && digits === '0';
        const belowMin = !zeroAllowed && config.min !== undefined
          && compareDigits(digits, config.min) < 0;
        const belowNonZero = !zeroAllowed && config.minNonZero !== undefined
          && compareDigits(digits, config.minNonZero) < 0;
        const aboveMax = config.max !== undefined
          && compareDigits(digits, config.max) > 0;
        if (belowMin || belowNonZero || aboveMax) {
          // fg-91: a documented range is a startup contract, not a silent clamp.
          invalid.push({
            key,
            value,
            expected: boundsError,
          });
        } else {
          process.env[key] = digits;
        }
      }
    }
  }

  // fg-63: blank means "enabled outside production"; an explicit value must be
  // a recognizable flag, otherwise the receiver fails closed at runtime but the
  // operator should see the typo at startup.
  if (process.env.GIT_WEBHOOKS_ENABLED !== undefined
      && String(process.env.GIT_WEBHOOKS_ENABLED).trim() !== '') {
    const normalized = String(process.env.GIT_WEBHOOKS_ENABLED).trim().toLowerCase();
    if (!WEBHOOK_FLAGS.has(normalized)) {
      invalid.push({
        key: 'GIT_WEBHOOKS_ENABLED',
        value: process.env.GIT_WEBHOOKS_ENABLED,
        expected: 'one of [true, false]',
      });
    } else {
      process.env.GIT_WEBHOOKS_ENABLED = normalized;
    }
  }

  // fg-182: invalid flags fail closed in the service; surface typos at startup.
  if (process.env.PLANNING_DRAFT_ENABLED !== undefined
      && String(process.env.PLANNING_DRAFT_ENABLED).trim() !== '') {
    const normalized = String(process.env.PLANNING_DRAFT_ENABLED).trim().toLowerCase();
    if (!WEBHOOK_FLAGS.has(normalized)) {
      invalid.push({
        key: 'PLANNING_DRAFT_ENABLED',
        value: process.env.PLANNING_DRAFT_ENABLED,
        expected: 'one of [true, false]',
      });
    } else {
      process.env.PLANNING_DRAFT_ENABLED = normalized;
    }
  }

  if (process.env.GIT_WEBHOOK_BASE_URL !== undefined
      && String(process.env.GIT_WEBHOOK_BASE_URL).trim() !== '') {
    try {
      const url = new URL(String(process.env.GIT_WEBHOOK_BASE_URL).trim());
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('scheme');
    } catch {
      invalid.push({
        key: 'GIT_WEBHOOK_BASE_URL',
        value: process.env.GIT_WEBHOOK_BASE_URL,
        expected: 'an absolute http(s) URL',
      });
    }
  }

  // JWT_SECRET must be at least 32 characters
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length < 32) {
    invalid.push({
      key: 'JWT_SECRET',
      value: '(too short)',
      expected: 'at least 32 characters',
    });
  }

  // ENCRYPTION_KEY must be exactly 64 hex characters
  if (process.env.ENCRYPTION_KEY) {
    const encKey = process.env.ENCRYPTION_KEY;
    if (!/^[0-9a-f]{64}$/i.test(encKey)) {
      invalid.push({
        key: 'ENCRYPTION_KEY',
        value: '(invalid format)',
        expected: '64 hexadecimal characters (256-bit key)',
      });
    }
  }

  // REDIS_URL required in production
  if (process.env.NODE_ENV === 'production') {
    for (const { key, description: _description } of productionRequiredEnvVars) {
      if (!process.env[key]) {
        missing.push(key);
      }
    }
  }

  return { missing, invalid, valid: missing.length === 0 && invalid.length === 0 };
}

function formatEnvErrors(errors) {
  const lines = [];
  if (errors.missing.length > 0) {
    lines.push('Missing required environment variables:');
    for (const key of errors.missing) {
      const varDef = requiredEnvVars.find(v => v.key === key);
      const prodVarDef = productionRequiredEnvVars.find(v => v.key === key);
      const description = varDef?.description || prodVarDef?.description || '';
      lines.push(`  - ${key} (${description})`);
    }
  }
  if (errors.invalid.length > 0) {
    lines.push('Invalid environment variable values:');
    for (const { key, value, expected } of errors.invalid) {
      lines.push(`  - ${key}=${value} (expected ${expected})`);
    }
  }
  return lines.join('\n');
}

if (process.env.NODE_ENV !== 'test') {
  const result = validateEnv();
  if (!result.valid) {
    logger.error('\n' + formatEnvErrors(result) + '\n');
    logger.error('Environment validation failed. Please check your .env file.\n');
    process.exit(1);
  } else {
    logger.info('Environment variables validated successfully.');
  }
}

module.exports = { validateEnv, formatEnvErrors, requiredEnvVars, productionRequiredEnvVars, optionalEnvVars };
