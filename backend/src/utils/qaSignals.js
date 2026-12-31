const { ValidationError } = require('../errors/HttpError');

/**
 * fg-170 D4/D3: shared normalization for the structured bug-fix signal and
 * bounded behavioral-QA retry/quarantine policy.
 */

const BUG_FIX_KEYS = Object.freeze(['isBugFix', 'is_bug_fix', 'bug_fix']);

const QA_POLICY_DEFAULTS = Object.freeze({
  max_retries: 0,
  retry_backoff_seconds: 30,
  quarantine_threshold: 3,
  quarantine_ttl_minutes: 60,
});

const QA_POLICY_BOUNDS = Object.freeze({
  max_retries: { min: 0, max: 2 },
  retry_backoff_seconds: { min: 0, max: 3600 },
  quarantine_threshold: { min: 0, max: 10 },
  quarantine_ttl_minutes: { min: 1, max: 10080 },
});

const RETRY_BACKOFF_CAP_SECONDS = 3600;

const RETRYABLE_ERROR_CODES = Object.freeze(new Set([
  'timeout',
  'qa_timeout',
  'qa_failed',
  'qa_session_failed',
  'publish_failed',
  'lease_expired',
]));

function normalizeBugFixValue(value, field = 'isBugFix') {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'boolean') return value;
  throw new ValidationError(`${field} must be a boolean or null`);
}

/**
 * Accept canonical camelCase (`isBugFix`) and snake_case (`is_bug_fix`) plus
 * the short `bug_fix` alias. Returns `{ present, value }`; absent means the
 * legacy title/description heuristic may be used.
 */
function extractBugFixSignal(source) {
  if (!source || typeof source !== 'object') return { present: false, value: undefined };
  for (const key of BUG_FIX_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined) {
      return { present: true, value: normalizeBugFixValue(source[key], key) };
    }
  }
  return { present: false, value: undefined };
}

function boundedInteger(value, fallback, bounds) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const integer = Math.trunc(parsed);
  return Math.max(bounds.min, Math.min(bounds.max, integer));
}

function normalizeQaPolicy(qa) {
  const source = qa && typeof qa === 'object' ? qa : {};
  return {
    max_retries: boundedInteger(
      source.max_retries, QA_POLICY_DEFAULTS.max_retries, QA_POLICY_BOUNDS.max_retries),
    retry_backoff_seconds: boundedInteger(
      source.retry_backoff_seconds, QA_POLICY_DEFAULTS.retry_backoff_seconds,
      QA_POLICY_BOUNDS.retry_backoff_seconds),
    quarantine_threshold: boundedInteger(
      source.quarantine_threshold, QA_POLICY_DEFAULTS.quarantine_threshold,
      QA_POLICY_BOUNDS.quarantine_threshold),
    quarantine_ttl_minutes: boundedInteger(
      source.quarantine_ttl_minutes, QA_POLICY_DEFAULTS.quarantine_ttl_minutes,
      QA_POLICY_BOUNDS.quarantine_ttl_minutes),
  };
}

function retryBackoffSeconds(policy, retryCount) {
  const base = normalizeQaPolicy(policy).retry_backoff_seconds;
  if (base <= 0) return 0;
  const exponent = Math.max(0, Math.min(10, Number(retryCount || 1) - 1));
  return Math.min(RETRY_BACKOFF_CAP_SECONDS, base * (2 ** exponent));
}

function isRetryableQaErrorCode(errorCode) {
  if (errorCode === undefined || errorCode === null) return false;
  return RETRYABLE_ERROR_CODES.has(String(errorCode).trim().toLowerCase());
}

module.exports = {
  QA_POLICY_DEFAULTS,
  QA_POLICY_BOUNDS,
  RETRY_BACKOFF_CAP_SECONDS,
  RETRYABLE_ERROR_CODES,
  normalizeBugFixValue,
  extractBugFixSignal,
  normalizeQaPolicy,
  retryBackoffSeconds,
  isRetryableQaErrorCode,
};
