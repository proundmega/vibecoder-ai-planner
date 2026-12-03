const DEFAULT_WEBHOOK_SECRET_GRACE_SECONDS = 24 * 60 * 60;
const MAX_WEBHOOK_SECRET_GRACE_SECONDS = 30 * 24 * 60 * 60;

function webhookSecretGraceSeconds() {
  const raw = process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_WEBHOOK_SECRET_GRACE_SECONDS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_WEBHOOK_SECRET_GRACE_SECONDS;
  // Keep the value inside PostgreSQL int range and bound the exposure window.
  return Math.min(MAX_WEBHOOK_SECRET_GRACE_SECONDS, Math.floor(parsed));
}

module.exports = {
  DEFAULT_WEBHOOK_SECRET_GRACE_SECONDS,
  MAX_WEBHOOK_SECRET_GRACE_SECONDS,
  webhookSecretGraceSeconds,
};
