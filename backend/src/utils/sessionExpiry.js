const { ValidationError } = require('../errors/HttpError');

const DEFAULT_TOKEN_EXPIRY_MINUTES = 30;
const MAX_TOKEN_EXPIRY_MINUTES = 10080;

/**
 * Resolve the JWT session lifetime from TOKEN_EXPIRY_MINUTES. Missing/blank
 * values keep the 30-minute default; anything else must be a plain base-10
 * integer within 1..10080 (7 days). Invalid configuration fails closed rather
 * than silently falling back or minting a negative/overflowing lifetime.
 */
function getTokenExpiryMinutes(env = process.env) {
  const raw = env.TOKEN_EXPIRY_MINUTES;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_TOKEN_EXPIRY_MINUTES;
  }
  const value = String(raw).trim();
  if (!/^\d+$/.test(value)) {
    throw new ValidationError(
      `TOKEN_EXPIRY_MINUTES must be an integer between 1 and ${MAX_TOKEN_EXPIRY_MINUTES}`
    );
  }
  const minutes = Number(value);
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > MAX_TOKEN_EXPIRY_MINUTES) {
    throw new ValidationError(
      `TOKEN_EXPIRY_MINUTES must be an integer between 1 and ${MAX_TOKEN_EXPIRY_MINUTES}`
    );
  }
  return minutes;
}

module.exports = {
  getTokenExpiryMinutes,
  DEFAULT_TOKEN_EXPIRY_MINUTES,
  MAX_TOKEN_EXPIRY_MINUTES,
};
