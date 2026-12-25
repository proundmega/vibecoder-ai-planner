const { redactText } = require('./harnessRedaction');

const MAX_DIAGNOSTIC_CHARS = 240;
const DIAGNOSTIC_STATUSES = new Set([402, 429]);

function nonEmptyString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function primitiveText(value) {
  if (typeof value === 'string') return nonEmptyString(value);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function extractProviderErrorMessage(body) {
  if (typeof body === 'string') return nonEmptyString(body);
  if (!body || typeof body !== 'object') return null;

  const error = body.error;
  if (typeof error === 'string') return nonEmptyString(error);
  if (error && typeof error === 'object') {
    const nested = nonEmptyString(error.message)
      || nonEmptyString(error.detail)
      || nonEmptyString(error.msg)
      || nonEmptyString(error.description)
      || primitiveText(error.code)
      || primitiveText(error.type);
    if (nested) return nested;
  }

  return nonEmptyString(body.message)
    || nonEmptyString(body.detail)
    || nonEmptyString(body.msg)
    || nonEmptyString(body.description)
    || nonEmptyString(body.raw);
}

function extractProviderErrorCode(body) {
  if (!body || typeof body !== 'object') return null;
  const error = body.error;
  const candidates = error && typeof error === 'object'
    ? [error.code, error.type]
    : [body.code, body.type];
  for (const candidate of candidates) {
    const value = primitiveText(candidate);
    if (value && value.toLowerCase() !== 'error') return value;
  }
  return null;
}

function sanitizeProviderDetail(value, apiKey) {
  const raw = nonEmptyString(value);
  if (!raw) return null;
  let text = raw;
  if (typeof apiKey === 'string' && apiKey.length >= 4) {
    text = text.split(apiKey).join('[REDACTED]');
  }
  text = redactText(text)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  if (text.length > MAX_DIAGNOSTIC_CHARS) {
    text = `${text.slice(0, MAX_DIAGNOSTIC_CHARS - 3).trimEnd()}...`;
  }
  return text;
}

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    const value = headers.get(name);
    return value == null ? null : String(value);
  }
  if (typeof headers === 'object') {
    const target = name.toLowerCase();
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() !== target) continue;
      if (Array.isArray(value)) return value.length ? String(value[0]) : null;
      return value == null ? null : String(value);
    }
  }
  return null;
}

function parseRetryAfterSeconds(value, now = Date.now()) {
  const raw = nonEmptyString(value);
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw);
    return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
  }
  const timestamp = Date.parse(raw);
  if (!Number.isFinite(timestamp)) return null;
  const seconds = Math.ceil((timestamp - now) / 1000);
  return seconds > 0 ? seconds : null;
}

function retryHintSeconds(headers, now = Date.now()) {
  const retryAfter = parseRetryAfterSeconds(readHeader(headers, 'retry-after'), now);
  if (retryAfter != null) return retryAfter;

  const reset = nonEmptyString(readHeader(headers, 'x-ratelimit-reset'));
  if (reset && /^\d+$/.test(reset)) {
    const epochSeconds = Number(reset);
    if (Number.isSafeInteger(epochSeconds) && epochSeconds > 1_000_000_000) {
      const seconds = Math.ceil(epochSeconds - now / 1000);
      if (seconds > 0) return seconds;
    }
  }
  return null;
}

/**
 * Human-readable, sanitized provider failure message. Only 402 (billing /
 * quota) and 429 (rate limit) include upstream detail and retry hints so other
 * failures keep their stable generic message and cannot echo arbitrary bodies.
 */
function providerFailureMessage({
  status,
  body = null,
  headers = null,
  apiKey = null,
  now = Date.now(),
} = {}) {
  const base = `Provider returned ${status}`;
  if (!DIAGNOSTIC_STATUSES.has(status)) return base;

  const message = sanitizeProviderDetail(extractProviderErrorMessage(body), apiKey);
  const code = sanitizeProviderDetail(extractProviderErrorCode(body), apiKey);
  const retrySeconds = retryHintSeconds(headers, now);
  const parts = [];
  if (message) parts.push(message);
  if (code && !(message && message.toLowerCase().includes(code.toLowerCase()))) {
    parts.push(`code=${code}`);
  }
  if (retrySeconds != null) parts.push(`retry after ${retrySeconds}s`);
  return parts.length ? `${base}: ${parts.join('; ')}` : base;
}

module.exports = {
  MAX_DIAGNOSTIC_CHARS,
  providerFailureMessage,
  extractProviderErrorMessage,
  extractProviderErrorCode,
  sanitizeProviderDetail,
  parseRetryAfterSeconds,
};
