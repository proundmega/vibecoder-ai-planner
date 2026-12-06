const { createCounter } = require('../metrics');

// fg-105 (fg-78 D1): expose the work the previous-secret cleanup loop does.
const cleared = createCounter(
  'git_webhook_previous_secret_cleanup_cleared_total',
  'Expired previous webhook secrets cleared by the cleanup loop',
  []
);

function recordCleared(count) {
  const value = Number(count);
  if (Number.isFinite(value) && value > 0) cleared.inc(value);
}

module.exports = { counters: { cleared }, recordCleared };
