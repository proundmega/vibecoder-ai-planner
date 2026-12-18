'use strict';

const CiBuildReconciler = require('../../services/CiBuildReconciler');
const { intervalSeconds } = require('../../services/CiBuildReconciler');

/**
 * fg-140/fg-141 manager housekeeping: reconcile queued/running Jenkins builds
 * in bounded batches at the configured CI reconcile interval. The manager
 * advisory lock prevents replica overlap.
 */
function intervalMs(value = process.env.CI_RECONCILE_INTERVAL_SECONDS) {
  return intervalSeconds(value) * 1000;
}

async function run() {
  return CiBuildReconciler.sweep({ limit: 20 });
}

module.exports = run;
module.exports.run = run;
module.exports.intervalMs = intervalMs;
