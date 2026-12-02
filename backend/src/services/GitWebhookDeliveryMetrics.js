const { createCounter, createGauge } = require('../metrics');

const OUTCOMES = ['received', 'applied', 'ignored', 'failed'];

const purged = createCounter(
  'git_webhook_deliveries_purged_total',
  'Git webhook delivery rows removed by the retention policy',
  []
);
const failures = createCounter(
  'git_webhook_delivery_retention_failures_total',
  'Git webhook delivery retention passes that failed',
  []
);
const rows = createGauge(
  'git_webhook_delivery_rows',
  'Retained git webhook delivery rows by outcome',
  ['outcome']
);
const oldest = createGauge(
  'git_webhook_delivery_oldest_received_timestamp_seconds',
  'Unix timestamp of the oldest retained git webhook delivery (0 when empty)'
);
const lastSuccess = createGauge(
  'git_webhook_delivery_retention_last_success_timestamp_seconds',
  'Unix timestamp of the last successful git webhook delivery retention pass'
);

function recordPurged(count) {
  const value = Number(count);
  if (Number.isFinite(value) && value > 0) purged.inc(value);
}

function recordFailure() {
  failures.inc();
}

function recordRows(counts = {}) {
  for (const outcome of OUTCOMES) {
    const value = Number(counts[outcome]);
    rows.labels(outcome).set(Number.isFinite(value) && value > 0 ? value : 0);
  }
}

function recordOldest(value) {
  if (!value) {
    oldest.set(0);
    return;
  }
  const ms = new Date(value).getTime();
  oldest.set(Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0);
}

function recordSuccess(at = new Date()) {
  const date = at instanceof Date ? at : new Date(at);
  const ms = date.getTime();
  lastSuccess.set(
    Number.isFinite(ms) ? Math.floor(ms / 1000) : Math.floor(Date.now() / 1000)
  );
}

module.exports = {
  counters: { purged, failures },
  gauges: { rows, oldest, lastSuccess },
  OUTCOMES,
  recordPurged,
  recordFailure,
  recordRows,
  recordOldest,
  recordSuccess,
};
