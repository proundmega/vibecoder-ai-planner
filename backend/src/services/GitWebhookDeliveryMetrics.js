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
// fg-76 (fg-66 D3): health signals operators can alert on without parsing logs.
const consecutiveFailures = createGauge(
  'git_webhook_delivery_retention_consecutive_failures',
  'Consecutive failed git webhook delivery retention passes'
);
const alert = createGauge(
  'git_webhook_delivery_retention_alert',
  'Active git webhook delivery retention alert by reason (1 active, 0 clear)',
  ['reason']
);
const ALERT_REASONS = Object.freeze(['failures', 'stale']);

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

/** Set the failure streak and the active alert reasons; clears the rest. */
function recordHealth({ consecutiveFailures: streak = 0, reasons = [] } = {}) {
  const value = Number(streak);
  consecutiveFailures.set(Number.isFinite(value) && value > 0 ? value : 0);
  const active = new Set(
    reasons && typeof reasons[Symbol.iterator] === 'function' ? reasons : []
  );
  for (const reason of ALERT_REASONS) {
    alert.labels(reason).set(active.has(reason) ? 1 : 0);
  }
}

function recordSuccess(at = new Date()) {
  const date = at instanceof Date ? at : new Date(at);
  const ms = date.getTime();
  lastSuccess.set(
    Number.isFinite(ms) ? Math.floor(ms / 1000) : Math.floor(Date.now() / 1000)
  );
}

async function unlabeledValue(gauge) {
  const value = await gauge.get();
  const values = value.values || [];
  return values.length > 0 ? values[0].value : 0;
}

async function labeledValue(gauge, labelName, labelValue) {
  const value = await gauge.get();
  const match = (value.values || []).find(
    (point) => point.labels && point.labels[labelName] === labelValue
  );
  return match ? match.value : 0;
}

/** fg-110 (fg-76 D2): current gauge values for the admin health endpoint. */
async function snapshot() {
  const lastSuccessSeconds = await unlabeledValue(lastSuccess);
  const oldestSeconds = await unlabeledValue(oldest);
  const failures = await unlabeledValue(consecutiveFailures);
  const activeAlerts = [];
  for (const reason of ALERT_REASONS) {
    if (await labeledValue(alert, 'reason', reason) === 1) {
      activeAlerts.push(reason);
    }
  }
  const rowsByOutcome = {};
  for (const outcome of OUTCOMES) {
    rowsByOutcome[outcome] = await labeledValue(rows, 'outcome', outcome);
  }
  return {
    lastSuccessAt: lastSuccessSeconds > 0
      ? new Date(lastSuccessSeconds * 1000)
      : null,
    consecutiveFailures: failures,
    activeAlerts,
    rows: rowsByOutcome,
    oldestReceivedAt: oldestSeconds > 0
      ? new Date(oldestSeconds * 1000)
      : null,
  };
}

module.exports = {
  counters: { purged, failures },
  gauges: { rows, oldest, lastSuccess, consecutiveFailures, alert },
  OUTCOMES,
  ALERT_REASONS,
  recordPurged,
  recordFailure,
  recordRows,
  recordOldest,
  recordSuccess,
  recordHealth,
  snapshot,
};
