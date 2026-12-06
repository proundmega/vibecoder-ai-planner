/**
 * fg-111 (fg-82 D1): shared provider-failure retry classification.
 *
 * The merge queue only requeues an error whose provider wrapper set
 * `details.retryable = true`. Keep the set explicit and conservative: a
 * transport timeout, an explicit throttling response or a provider-side 5xx
 * is retryable; a validation/auth/not-found/conflict response is not.
 *
 * GitHub secondary rate limits surface as a 403 with a rate-limit message;
 * the API helper's own retries have already been exhausted when this runs.
 */
function isRetryableStatus(status, text = '') {
  if (status === 408 || status === 425 || status === 429) return true;
  if (typeof status === 'number' && status >= 500) return true;
  if (status === 403 && /rate limit/i.test(String(text || ''))) return true;
  return false;
}

module.exports = { isRetryableStatus };
