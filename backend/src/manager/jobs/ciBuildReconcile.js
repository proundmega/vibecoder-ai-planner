'use strict';

const CiBuildReconciler = require('../../services/CiBuildReconciler');

/**
 * fg-140 manager housekeeping: reconcile queued/running Jenkins builds in
 * bounded batches. The manager advisory lock prevents replica overlap.
 */
async function run() {
  return CiBuildReconciler.sweep({ limit: 20 });
}

module.exports = run;
module.exports.run = run;
