const { pool } = require('../db');
const GitProjectService = require('./GitProjectService');
const HarnessAuditService = require('./HarnessAuditService');
const HarnessMetrics = require('./HarnessMetrics');
const NotificationService = require('./NotificationService');
const PhaseService = require('./PhaseService');
const { getCapabilities } = require('../providers/git/GitProvider');
const logger = require('../utils/logger');
const {
  NotFoundError,
  ValidationError,
  ConflictError,
} = require('../errors/HttpError');

/**
 * fg-36d2 (FR9): roll back a merged change through a provider revert PR/MR.
 *
 * A rollback is never a force-push or a history rewrite: GitHub opens a revert
 * pull request and GitLab opens a revert merge request from a fresh
 * `vibecode/revert-*` branch. The merge commit is pinned from the incident, the
 * incident is claimed once (`rollback_requested`), the ticket is reopened and
 * the rollback is audited and announced. A stale claim can be retried after a
 * short lease.
 */

const CLAIM_LEASE_MINUTES = 15;
const MAX_ERROR_CHARS = 1000;
const DEFAULT_RECONCILE_LIMIT = 20;
const DEFAULT_RECONCILE_MIN_AGE_SECONDS = 60;
const MAX_RECONCILE_LIMIT = 100;

function cleanText(value, max = MAX_ERROR_CHARS) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function reviewNumberFromUrl(url) {
  const match = String(url || '').match(
    /\/(?:pull|pulls|merge_requests)\/(\d+)\/?$/);
  return match ? parseInt(match[1], 10) : null;
}

function sameSha(left, right) {
  if (left == null || right == null) return false;
  return String(left).trim().toLowerCase() === String(right).trim().toLowerCase();
}

function mapIncident(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: Number(row.project_id),
    ticketId: Number(row.ticket_id),
    mergeQueueId: row.merge_queue_id || null,
    verificationId: row.verification_id || null,
    provider: row.provider || null,
    mergeCommitSha: row.merge_commit_sha || null,
    status: row.status,
    reason: row.reason,
    severity: row.severity,
    checks: row.checks || null,
    rollbackUrl: row.rollback_url || null,
    rollbackCommitSha: row.rollback_commit_sha || null,
    rollbackRequestedAt: row.rollback_requested_at || null,
    rolledBackAt: row.rolled_back_at || null,
    rollbackError: row.rollback_error || null,
    notifiedAt: row.notified_at || null,
    openedAt: row.opened_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at || null,
  };
}

class PostMergeRollbackService {
  constructor(options = {}) {
    this.git = options.git || GitProjectService;
    this.audit = options.audit || HarnessAuditService;
    this.notifications = options.notifications || NotificationService;
    this.phase = options.phase || PhaseService;
    this.db = options.db || { pool };
    this.log = options.log || logger;
    this.metrics = options.metrics || HarnessMetrics;
  }

  async linkAutonomyIncident(incident) {
    if (!incident || !incident.id) return;
    try {
      if (incident.merge_queue_id) {
        await this.db.pool.query(
          `UPDATE autonomy_decisions
              SET revert_incident_id = COALESCE(revert_incident_id, $2)
            WHERE merge_queue_id = $1`,
          [incident.merge_queue_id, incident.id]
        );
      } else if (incident.merge_commit_sha) {
        await this.db.pool.query(
          `UPDATE autonomy_decisions
              SET revert_incident_id = COALESCE(revert_incident_id, $3)
            WHERE ticket_id = $1 AND merge_commit_sha = $2`,
          [incident.ticket_id, incident.merge_commit_sha, incident.id]
        );
      }
    } catch (error) {
      this.log.warn(
        `Autonomy revert-incident link failed for incident ${incident.id}: ${error.message}`);
    }
  }

  recordRollbackMetric(outcome, provider) {
    try {
      this.metrics.recordRollback({ outcome, provider: provider || 'unknown' });
    } catch (error) {
      this.log.warn(`Rollback metric failed: ${error.message}`);
    }
  }

  async loadIncident(projectId, ticketId, incidentId = null) {
    const params = [projectId, ticketId];
    let where = 'i.project_id = $1 AND i.ticket_id = $2';
    if (incidentId) {
      params.push(incidentId);
      where += ' AND i.id = $3';
    }
    // Without an incident id the latest incident is selected, including a
    // terminal one, so a closed incident returns the documented 409 instead
    // of a misleading 404.
    const { rows } = await this.db.pool.query(
      `SELECT i.*
         FROM merge_incidents i
        WHERE ${where}
        ORDER BY i.opened_at DESC, i.id DESC
        LIMIT 1`,
      params
    );
    return rows[0] || null;
  }

  async failRollback(incidentId, error, provider = null) {
    this.recordRollbackMetric('failed', provider);
    await this.db.pool.query(
      `UPDATE merge_incidents
          SET status = 'open', rollback_error = $2, updated_at = NOW()
        WHERE id = $1 AND status = 'rollback_requested'`,
      [incidentId, cleanText(error)]
    );
  }

  /**
   * fg-67 (fg-36 D16): reconcile active rollback incidents with the provider.
   * A merged revert completes the incident; a revert closed without merging
   * returns it to `open` so a new rollback can be requested. Provider errors
   * leave the incident untouched for the next sweep.
   */
  async reconcile({
    limit = DEFAULT_RECONCILE_LIMIT,
    minAgeSeconds = DEFAULT_RECONCILE_MIN_AGE_SECONDS,
  } = {}) {
    const cappedLimit = Math.min(
      Math.max(Number(limit) || DEFAULT_RECONCILE_LIMIT, 1),
      MAX_RECONCILE_LIMIT
    );
    const age = Math.min(
      Math.max(Number(minAgeSeconds) || 0, 0),
      86400
    );
    const { rows } = await this.db.pool.query(
      `SELECT *
         FROM merge_incidents
        WHERE status = 'rollback_requested'
          AND rollback_url IS NOT NULL
          AND COALESCE(rollback_requested_at, updated_at)
              <= NOW() - ($1::int * INTERVAL '1 second')
        ORDER BY COALESCE(rollback_requested_at, updated_at) ASC
        LIMIT $2`,
      [age, cappedLimit]
    );
    const summary = {
      processed: 0,
      completed: 0,
      reopened: 0,
      errors: 0,
      incidents: [],
    };
    for (const incident of rows) {
      summary.processed += 1;
      try {
        const reviewNumber = reviewNumberFromUrl(incident.rollback_url);
        if (!reviewNumber) {
          summary.errors += 1;
          this.log.warn(
            `Rollback incident ${incident.id} has an unreadable revert URL`);
          continue;
        }
        const review = await this.git.getReviewRequestByNumber(
          Number(incident.project_id),
          reviewNumber,
          { provider: incident.provider }
        );
        if (!review) {
          summary.errors += 1;
          this.log.warn(
            `Revert review ${reviewNumber} for incident ${incident.id} could not be read`);
          continue;
        }
        if (review.merged === true || review.state === 'merged') {
          const completed = await this._completeRollback(incident);
          if (completed) {
            summary.completed += 1;
            summary.incidents.push(mapIncident(completed));
          }
          continue;
        }
        if (review.state === 'closed') {
          const reopened = await this._reopenClosedRevert(incident);
          if (reopened) {
            summary.reopened += 1;
            summary.incidents.push(mapIncident(reopened));
          }
        }
      } catch (error) {
        summary.errors += 1;
        this.recordRollbackMetric('failed', incident.provider);
        this.log.warn(
          `Rollback reconciliation failed for incident ${incident.id}: ${error.message}`);
      }
    }
    return summary;
  }

  async _completeRollback(incident) {
    const { rows } = await this.db.pool.query(
      `UPDATE merge_incidents
          SET status = 'rolled_back',
              rolled_back_at = COALESCE(rolled_back_at, NOW()),
              closed_at = COALESCE(closed_at, NOW()),
              rollback_error = NULL,
              updated_at = NOW()
        WHERE id = $1 AND status = 'rollback_requested'
        RETURNING *`,
      [incident.id]
    );
    const row = rows[0];
    if (!row) return null;
    this.recordRollbackMetric('completed', row.provider || incident.provider);
    try {
      await this.audit.recordRollback({
        projectId: Number(incident.project_id),
        ticketId: Number(incident.ticket_id),
        actorType: 'system',
        actorId: null,
        reason: 'revert merged; rollback incident closed',
        beforeSha: incident.merge_commit_sha || null,
        afterSha: incident.rollback_commit_sha || null,
        prUrl: incident.rollback_url || null,
        dedupeKey: `rollback-complete:${incident.id}`,
        payload: {
          incidentId: incident.id,
          status: 'rolled_back',
          provider: incident.provider || null,
          mergeCommitSha: incident.merge_commit_sha || null,
          rollbackUrl: incident.rollback_url || null,
          rollbackCommitSha: incident.rollback_commit_sha || null,
        },
      });
    } catch (error) {
      this.log.warn(
        `Rollback completion audit failed for incident ${incident.id}: ${error.message}`);
    }
    return row;
  }

  async _reopenClosedRevert(incident) {
    const reason = 'The revert review closed without merging; request the rollback again';
    const { rows } = await this.db.pool.query(
      `UPDATE merge_incidents
          SET status = 'open',
              rollback_url = NULL,
              rollback_commit_sha = NULL,
              rollback_requested_at = NULL,
              rollback_error = $2,
              updated_at = NOW()
        WHERE id = $1 AND status = 'rollback_requested'
        RETURNING *`,
      [incident.id, reason]
    );
    const row = rows[0];
    if (!row) return null;
    this.recordRollbackMetric('reopened', row.provider || incident.provider);
    try {
      await this.audit.recordRollback({
        projectId: Number(incident.project_id),
        ticketId: Number(incident.ticket_id),
        actorType: 'system',
        actorId: null,
        reason,
        beforeSha: incident.merge_commit_sha || null,
        afterSha: incident.rollback_commit_sha || null,
        prUrl: incident.rollback_url || null,
        dedupeKey: `rollback-reopen:${incident.id}:${String(
          incident.rollback_requested_at || incident.updated_at || 'unknown')}`,
        payload: {
          incidentId: incident.id,
          status: 'open',
          provider: incident.provider || null,
          mergeCommitSha: incident.merge_commit_sha || null,
          rollbackUrl: incident.rollback_url || null,
          rollbackCommitSha: incident.rollback_commit_sha || null,
        },
      });
    } catch (error) {
      this.log.warn(
        `Rollback reopen audit failed for incident ${incident.id}: ${error.message}`);
    }
    return row;
  }

  async rollback(projectId, ticketId, {
    incidentId = null,
    expectedMergeCommitSha = null,
    actorId = null,
    reason = null,
  } = {}) {
    let incident = await this.loadIncident(projectId, ticketId, incidentId);
    if (!incident) {
      throw new NotFoundError('No merge incident to roll back');
    }
    if (incident.status === 'closed') {
      throw new ConflictError('The merge incident is closed');
    }
    if (incident.status === 'rolled_back') {
      this.recordRollbackMetric('already_completed', incident.provider);
      return {
        rollbackRequested: true,
        alreadyCompleted: true,
        incident: mapIncident(incident),
      };
    }
    if (incident.status === 'rollback_requested' && incident.rollback_url) {
      this.recordRollbackMetric('already_requested', incident.provider);
      return {
        rollbackRequested: true,
        alreadyRequested: true,
        incident: mapIncident(incident),
      };
    }
    if (expectedMergeCommitSha
        && !sameSha(expectedMergeCommitSha, incident.merge_commit_sha)) {
      throw new ConflictError(
        'The merge commit does not match the incident',
        {
          expectedMergeCommitSha,
          mergeCommitSha: incident.merge_commit_sha,
        }
      );
    }
    if (!incident.merge_commit_sha) {
      throw new ValidationError('The incident has no merge commit SHA');
    }

    // A stale claim (crashed after the claim) can be retried; a fresh claim is
    // returned as in progress so concurrent requests cannot open two reverts.
    // Every claim resets the lease timestamp: keeping the old stale value would
    // let two concurrent retries both pass the stale predicate and open two
    // reverts.
    const claimed = await this.db.pool.query(
      `UPDATE merge_incidents
          SET status = 'rollback_requested',
              rollback_requested_at = NOW(),
              rollback_error = NULL,
              updated_at = NOW()
        WHERE id = $1
          AND (status IN ('open', 'acknowledged')
               OR (status = 'rollback_requested'
                   AND rollback_requested_at < NOW() - ($2::int * INTERVAL '1 minute')))
        RETURNING *`,
      [incident.id, CLAIM_LEASE_MINUTES]
    );
    if (!claimed.rows[0]) {
      incident = await this.loadIncident(projectId, ticketId, incident.id);
      if (incident && incident.status === 'rolled_back') {
        this.recordRollbackMetric('already_completed', incident.provider);
        return {
          rollbackRequested: true,
          alreadyCompleted: true,
          incident: mapIncident(incident),
        };
      }
      this.recordRollbackMetric('in_progress', incident && incident.provider);
      return {
        rollbackRequested: true,
        inProgress: true,
        incident: mapIncident(incident || {}),
      };
    }
    incident = claimed.rows[0];

    const capabilities = (() => {
      try {
        return getCapabilities(incident.provider);
      } catch {
        return null;
      }
    })();
    if (!capabilities || capabilities.supportsRevert !== true) {
      await this.failRollback(
        incident.id,
        `The ${incident.provider || 'selected'} provider does not support reverts`,
        incident.provider);
      const error = new ConflictError(
        'The Git provider does not support review reverts');
      error.details = {
        provider: incident.provider || null,
        reason: 'revert_unsupported',
      };
      throw error;
    }

    let rollback;
    try {
      rollback = await this.git.revertReview(projectId, ticketId, {
        provider: incident.provider,
        expectedMergeCommitSha: incident.merge_commit_sha,
      });
    } catch (error) {
      await this.failRollback(incident.id, error.message, incident.provider);
      throw error;
    }

    const updated = await this.db.pool.query(
      `UPDATE merge_incidents
          SET status = 'rollback_requested',
              rollback_url = $2,
              rollback_commit_sha = $3,
              rollback_error = NULL,
              updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [
        incident.id,
        rollback.url || null,
        rollback.revertCommitSha || null,
      ]
    );
    const finalIncident = updated.rows[0] || incident;

    await this.linkAutonomyIncident(finalIncident);

    await this.db.pool.query(
      "UPDATE tickets SET pr_state = 'reverted', updated_at = NOW() WHERE id = $1",
      [ticketId]
    );

    let ticketPhase = null;
    let warning = null;
    try {
      const transition = await this.phase.transition(
        ticketId,
        'in_progress',
        'human',
        actorId,
        {
          reason: 'merge_rollback',
          incidentId: finalIncident.id,
          rollbackUrl: rollback.url || null,
          mergeCommitSha: incident.merge_commit_sha,
        }
      );
      ticketPhase = transition && transition.toPhase
        ? transition.toPhase
        : 'in_progress';
    } catch (error) {
      warning = `Rollback opened but ticket ${ticketId} could not reopen: ${error.message}`;
      this.log.warn(warning);
    }

    let auditRecorded = false;
    try {
      await this.audit.recordRollback({
        projectId,
        ticketId,
        actorType: 'user',
        actorId,
        reason: reason || 'merge reverted after an incident',
        beforeSha: incident.merge_commit_sha,
        afterSha: rollback.revertCommitSha || null,
        prUrl: rollback.url || null,
        dedupeKey: `rollback:${finalIncident.id}`,
        payload: {
          incidentId: finalIncident.id,
          verificationId: finalIncident.verification_id || null,
          provider: incident.provider || null,
          rollbackNumber: rollback.number == null ? null : rollback.number,
          rollbackBranch: rollback.branch || null,
          rollbackState: rollback.state || null,
        },
      });
      auditRecorded = true;
    } catch (error) {
      warning = warning || `rollback audit failed: ${error.message}`;
      this.log.warn(
        `Rollback audit failed for incident ${finalIncident.id}: ${error.message}`);
    }

    try {
      await this.notifications.createForMergeRollback(
        finalIncident, rollback);
    } catch (error) {
      warning = warning || `rollback notification failed: ${error.message}`;
      this.log.warn(
        `Rollback notification failed for incident ${finalIncident.id}: ${error.message}`);
    }

    this.recordRollbackMetric('requested', finalIncident.provider || incident.provider);
    return {
      rollbackRequested: true,
      incident: mapIncident(finalIncident),
      rollback: {
        url: rollback.url || null,
        number: rollback.number == null ? null : rollback.number,
        branch: rollback.branch || null,
        revertCommitSha: rollback.revertCommitSha || null,
        state: rollback.state || null,
      },
      ticketPhase,
      auditRecorded,
      warning,
    };
  }
}

const instance = new PostMergeRollbackService();
module.exports = instance;
module.exports.PostMergeRollbackService = PostMergeRollbackService;
module.exports.mapIncident = mapIncident;
