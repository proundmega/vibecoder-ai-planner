const { pool } = require('../db');
const CiIntegrationService = require('./CiIntegrationService');
const logger = require('../utils/logger');

const DEFAULT_INTERVAL_SECONDS = 30;
const DEFAULT_BATCH = 20;

function intervalSeconds(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 5 && parsed <= 3600
    ? parsed
    : DEFAULT_INTERVAL_SECONDS;
}

class CiBuildReconciler {
  constructor({ db = pool, ci = CiIntegrationService, log = logger } = {}) {
    this.db = db;
    this.ci = ci;
    this.log = log;
    this.timer = null;
  }

  async sweep({ limit = DEFAULT_BATCH } = {}) {
    // Manager remediation must obey the same kill switch as routes/triggers.
    if (!CiIntegrationService.featureEnabled()) {
      return { processed: 0, failed: 0, scanned: 0, skipped: 'CI integration disabled' };
    }
    const batch = Math.max(1, Math.min(Number(limit) || DEFAULT_BATCH, 100));
    const result = await this.db.query(
      `SELECT id FROM ci_builds
        WHERE status IN ('queued', 'running')
        ORDER BY last_polled_at ASC NULLS FIRST, created_at ASC
        LIMIT $1`,
      [batch]
    );
    let processed = 0;
    let failed = 0;
    for (const row of result.rows || []) {
      try {
        await this.ci.reconcileBuild(row.id);
        processed += 1;
      } catch (error) {
        failed += 1;
        this.log.warn(`CI build reconciliation failed for ${row.id}: ${error.message}`);
      }
    }
    return { processed, failed, scanned: (result.rows || []).length };
  }

  start() {
    if (!CiIntegrationService.featureEnabled()) {
      return () => {};
    }
    const seconds = intervalSeconds(process.env.CI_RECONCILE_INTERVAL_SECONDS);
    const tick = () => {
      this.sweep().catch(error => {
        this.log.warn(`CI build reconciliation sweep failed: ${error.message}`);
      });
    };
    this.timer = setInterval(tick, seconds * 1000);
    this.timer.unref?.();
    tick();
    return () => {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
    };
  }
}

module.exports = new CiBuildReconciler();
module.exports.CiBuildReconciler = CiBuildReconciler;
module.exports.DEFAULT_BATCH = DEFAULT_BATCH;
module.exports.intervalSeconds = intervalSeconds;
