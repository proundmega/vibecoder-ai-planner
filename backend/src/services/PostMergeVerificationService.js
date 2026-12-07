const { pool } = require('../db');
const GitProjectService = require('./GitProjectService');
const HarnessAuditService = require('./HarnessAuditService');
const HarnessMetrics = require('./HarnessMetrics');
const MergeSmokeService = require('./MergeSmokeService');
const { getCapabilities } = require('../providers/git/GitProvider');
const NotificationService = require('./NotificationService');
const logger = require('../utils/logger');
const { redactText } = require('../utils/harnessRedaction');
const {
  NotFoundError,
  ValidationError,
} = require('../errors/HttpError');

/**
 * fg-36d1 (FR8): verify the base branch after a queue merge.
 *
 * The verifier reads the provider checks attached to the recorded merge
 * commit. A project opts in with `post_merge_verify`; the queue starts one
 * verification per merge queue row, and a bounded sweep retries pending rows
 * until the project deadline. A real failure fails immediately; missing,
 * pending or absent checks wait for the deadline (base CI may still be
 * starting). A failure/timeout opens one incident, notifies the project
 * audience and records an `audit.merge` event with a verification payload.
 *
 * It never un-merges: the queue row stays `merged` and the ticket stays
 * `done`. Rollback/revert and reopen are fg-36d2.
 */

const DEFAULT_TIMEOUT_SECONDS = 900;
const DEFAULT_POLL_SECONDS = 15;
const MIN_POLL_SECONDS = 5;
const MAX_POLL_SECONDS = 300;
const DEFAULT_LIMIT = 20;
const MAX_SWEEP_BATCHES = 5;
const MAX_SWEEP_BATCHES_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_ERROR_CHARS = 1000;
const GREEN = new Set(['success']);
const TRANSIENT = new Set(['pending']);

function cleanText(value, max = MAX_ERROR_CHARS) {
  if (value === null || value === undefined) return null;
  const text = redactText(String(value));
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function normalizeChecksRequired(value) {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function providerSupportsCommitChecks(providerId) {
  try {
    return getCapabilities(providerId).supportsCommitChecks === true;
  } catch {
    return false;
  }
}

function providerSupportsDeployments(providerId) {
  try {
    return getCapabilities(providerId).supportsDeployments === true;
  } catch {
    return false;
  }
}

function normalizeDeployEnvironment(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text.slice(0, 100);
}

function summarizeDeployment(result, environment) {
  const state = result && result.state ? String(result.state) : 'missing';
  const details = {
    environment,
    state,
    url: (result && result.url) || null,
    deploymentId: (result && result.deploymentId) || null,
    statusId: (result && result.statusId) || null,
  };
  if (state === 'success') {
    return { outcome: 'passed', details, reason: 'deployment_green' };
  }
  if (state === 'failure') {
    return {
      outcome: 'failed',
      details,
      reason: 'deployment_failed',
      errorCode: 'VERIFY_DEPLOY_FAILED',
    };
  }
  return {
    outcome: 'pending',
    details,
    reason: state === 'missing' ? 'deployment_missing' : 'deployment_pending',
  };
}

function normalizeSmokeCommand(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text.slice(0, 500);
}

function normalizeSmokeTimeout(value) {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 30) return 600;
  return Math.min(parsed, 86400);
}

function pollSeconds() {
  const value = parseInt(process.env.MERGE_VERIFY_POLL_SECONDS, 10);
  if (!Number.isFinite(value) || value < MIN_POLL_SECONDS) {
    return DEFAULT_POLL_SECONDS;
  }
  return Math.min(value, MAX_POLL_SECONDS);
}

function clampBatches(value) {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed)) return MAX_SWEEP_BATCHES;
  return Math.max(1, Math.min(MAX_SWEEP_BATCHES_LIMIT, parsed));
}

function clampLimit(value) {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_LIMIT;
  return Math.min(parsed, MAX_LIMIT);
}

/**
 * Verification policy differs from the merge gate: at merge time no evidence
 * fails closed, but after the merge the base pipeline may not have started.
 * A real failure/unknown state fails now; missing/pending evidence waits for
 * the deadline.
 */
function summarize(checks, required) {
  const list = Array.isArray(checks) ? checks : [];
  const failing = list
    .filter(check => !GREEN.has(check.state) && !TRANSIENT.has(check.state))
    .map(check => check.name);
  const missing = required.filter(name => !list.some(check => check.name === name));
  const pending = list
    .filter(check => TRANSIENT.has(check.state))
    .map(check => check.name);
  const evidence = {
    state: 'none',
    reason: 'no_checks_reported',
    failing,
    missing,
    pending,
    checks: list,
  };
  if (failing.length > 0) {
    return {
      ...evidence,
      outcome: 'failed',
      state: 'failure',
      reason: 'check_failed',
    };
  }
  if (missing.length > 0) {
    return {
      ...evidence,
      outcome: 'pending',
      state: 'pending',
      reason: 'required_check_missing',
    };
  }
  if (pending.length > 0) {
    return {
      ...evidence,
      outcome: 'pending',
      state: 'pending',
      reason: 'check_pending',
    };
  }
  if (list.length === 0) return { ...evidence, outcome: 'pending' };
  return {
    ...evidence,
    outcome: 'passed',
    state: 'success',
    reason: 'checks_green',
  };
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

function mapRow(row, incident = null) {
  if (!row) return null;
  return {
    id: row.id,
    mergeQueueId: row.merge_queue_id,
    projectId: Number(row.project_id),
    ticketId: Number(row.ticket_id),
    provider: row.provider,
    mergeCommitSha: row.merge_commit_sha,
    baseBranch: row.base_branch || null,
    status: row.status,
    requiredChecks: normalizeChecksRequired(row.required_checks),
    checks: row.checks || null,
    attempts: row.attempts == null ? 0 : Number(row.attempts),
    errorCode: row.error_code || null,
    error: row.error || null,
    deadlineAt: row.deadline_at,
    nextCheckAt: row.next_check_at,
    verifiedAt: row.verified_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    incident: incident ? mapIncident(incident) : null,
  };
}

function incidentFromJoin(row) {
  if (!row || !row.incident_id) return null;
  return {
    id: row.incident_id,
    project_id: row.project_id,
    ticket_id: row.ticket_id,
    merge_queue_id: row.merge_queue_id,
    verification_id: row.id,
    provider: row.provider,
    merge_commit_sha: row.merge_commit_sha,
    status: row.incident_status,
    reason: row.incident_reason,
    severity: row.incident_severity,
    checks: row.incident_checks || null,
    rollback_url: row.incident_rollback_url,
    rollback_commit_sha: row.incident_rollback_commit_sha || null,
    rollback_requested_at: row.incident_rollback_requested_at || null,
    rolled_back_at: row.incident_rolled_back_at || null,
    rollback_error: row.incident_rollback_error || null,
    notified_at: row.incident_notified_at || null,
    opened_at: row.incident_opened_at,
    updated_at: row.incident_opened_at,
    closed_at: null,
  };
}

class PostMergeVerificationService {
  constructor(options = {}) {
    this.git = options.git || GitProjectService;
    this.audit = options.audit || HarnessAuditService;
    this.notifications = options.notifications || NotificationService;
    this.db = options.db || { pool };
    this.log = options.log || logger;
    this.now = options.now || (() => Date.now());
    this.metrics = options.metrics || HarnessMetrics;
    this.smoke = options.smoke || MergeSmokeService;
  }

  recordVerificationMetric(outcome, provider) {
    try {
      this.metrics.recordVerification({
        outcome,
        provider: provider || 'unknown',
      });
    } catch (error) {
      this.log.warn(`Verification metric failed: ${error.message}`);
    }
  }

  async settings(projectId) {
    const { rows } = await this.db.pool.query(
      `SELECT post_merge_verify, post_merge_verify_timeout_seconds,
              post_merge_verify_required_checks,
              post_merge_deploy_environment,
              post_merge_smoke_command,
              post_merge_smoke_timeout_seconds
         FROM projects
        WHERE id = $1 AND deleted_at IS NULL`,
      [projectId]
    );
    if (!rows[0]) throw new NotFoundError('Project not found');
    const row = rows[0];
    const timeout = Number(row.post_merge_verify_timeout_seconds);
    return {
      enabled: row.post_merge_verify === true,
      timeoutSeconds: Number.isFinite(timeout) && timeout >= 30
        ? Math.min(timeout, 86400)
        : DEFAULT_TIMEOUT_SECONDS,
      requiredChecks: normalizeChecksRequired(
        row.post_merge_verify_required_checks),
      deployEnvironment: normalizeDeployEnvironment(
        row.post_merge_deploy_environment),
      smokeCommand: normalizeSmokeCommand(row.post_merge_smoke_command),
      smokeTimeoutSeconds: normalizeSmokeTimeout(
        row.post_merge_smoke_timeout_seconds),
    };
  }

  async findByQueueId(mergeQueueId) {
    const { rows } = await this.db.pool.query(
      `SELECT v.*,
              i.id AS incident_id, i.status AS incident_status,
              i.reason AS incident_reason, i.severity AS incident_severity,
              i.checks AS incident_checks,
              i.rollback_url AS incident_rollback_url,
              i.rollback_commit_sha AS incident_rollback_commit_sha,
              i.rollback_requested_at AS incident_rollback_requested_at,
              i.rolled_back_at AS incident_rolled_back_at,
              i.rollback_error AS incident_rollback_error,
              i.notified_at AS incident_notified_at,
              i.opened_at AS incident_opened_at
         FROM merge_verifications v
         LEFT JOIN merge_incidents i ON i.verification_id = v.id
        WHERE v.merge_queue_id = $1`,
      [mergeQueueId]
    );
    if (!rows[0]) return null;
    return mapRow(rows[0], incidentFromJoin(rows[0]));
  }

  async latestForTicket(projectId, ticketId) {
    const { rows } = await this.db.pool.query(
      `SELECT v.*,
              i.id AS incident_id, i.status AS incident_status,
              i.reason AS incident_reason, i.severity AS incident_severity,
              i.checks AS incident_checks,
              i.rollback_url AS incident_rollback_url,
              i.rollback_commit_sha AS incident_rollback_commit_sha,
              i.rollback_requested_at AS incident_rollback_requested_at,
              i.rolled_back_at AS incident_rolled_back_at,
              i.rollback_error AS incident_rollback_error,
              i.notified_at AS incident_notified_at,
              i.opened_at AS incident_opened_at
         FROM merge_verifications v
         LEFT JOIN merge_incidents i ON i.verification_id = v.id
        WHERE v.project_id = $1 AND v.ticket_id = $2
        ORDER BY v.created_at DESC, v.id DESC
        LIMIT 1`,
      [projectId, ticketId]
    );
    if (!rows[0]) {
      throw new NotFoundError('No post-merge verification for this ticket');
    }
    return mapRow(rows[0], incidentFromJoin(rows[0]));
  }

  /**
   * Record (idempotently) and immediately evaluate one merge verification.
   * A disabled project or a merge without a commit SHA returns `skipped`
   * without writing a row.
   */
  async start({
    projectId,
    ticketId,
    mergeQueueId,
    provider = null,
    mergeCommitSha = null,
    baseBranch = null,
    actorId = null,
  }) {
    const settings = await this.settings(projectId);
    if (!settings.enabled) {
      return { status: 'skipped', reason: 'disabled' };
    }
    if (!mergeCommitSha) {
      return { status: 'skipped', reason: 'no_merge_commit' };
    }
    if (!providerSupportsCommitChecks(provider || 'github')) {
      // A provider without a commit-check API cannot be verified; skip rather
      // than open a false incident after the deadline.
      return { status: 'skipped', reason: 'unsupported_provider' };
    }

    const inserted = await this.db.pool.query(
      `INSERT INTO merge_verifications
         (merge_queue_id, project_id, ticket_id, provider, merge_commit_sha,
          base_branch, status, required_checks, deadline_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7::jsonb,
               NOW() + ($8::int * INTERVAL '1 second'))
       ON CONFLICT (merge_queue_id) DO NOTHING
       RETURNING *`,
      [
        mergeQueueId,
        projectId,
        ticketId,
        provider || 'github',
        mergeCommitSha,
        baseBranch || null,
        JSON.stringify(settings.requiredChecks),
        settings.timeoutSeconds,
      ]
    );

    let row = inserted.rows[0];
    if (!row) {
      const current = await this.findByQueueId(mergeQueueId);
      if (!current) {
        throw new ValidationError(
          'The merge verification could not be recorded');
      }
      if (current.status !== 'pending') {
        // A retry returns the terminal row and never opens a second incident.
        return current;
      }
      return this.runOne(current.id, { force: true, actorId });
    }
    return this.runOne(row.id, { force: true, actorId });
  }

  /**
   * Claim and evaluate one verification. The conditional update is the lease:
   * a concurrent sweep cannot evaluate the same row twice, and a terminal row
   * is never reopened.
   */
  async runOne(id, { force = false, actorId = null } = {}) {
    const claimed = await this.db.pool.query(
      `UPDATE merge_verifications
          SET attempts = attempts + 1,
              next_check_at = NOW() + ($2::int * INTERVAL '1 second'),
              updated_at = NOW()
        WHERE id = $1 AND status = 'pending'
          AND ($3::boolean OR next_check_at <= NOW())
        RETURNING *`,
      [id, pollSeconds(), force === true]
    );
    let row = claimed.rows[0];
    if (!row) {
      const current = await this.db.pool.query(
        'SELECT * FROM merge_verifications WHERE id = $1', [id]);
      if (!current.rows[0]) {
        throw new NotFoundError('Merge verification not found');
      }
      const incident = current.rows[0].status === 'pending'
        ? null
        : await this.incidentFor(id);
      return mapRow(current.rows[0], incident);
    }

    let result;
    try {
      result = await this.git.getCommitChecks(
        row.project_id, row.merge_commit_sha, { provider: row.provider });
    } catch (error) {
      return this.onProviderError(row, error);
    }

    const required = normalizeChecksRequired(row.required_checks);
    const gate = summarize(result && result.checks, required);
    if (gate.outcome === 'passed') {
      const settings = await this.settings(row.project_id);
      if (settings.deployEnvironment) {
        const deploy = await this.deploymentGate(row, settings.deployEnvironment);
        gate.deployment = deploy.details;
        if (deploy.outcome === 'failed') {
          return this.finalize(row, {
            status: 'failed',
            gate,
            errorCode: deploy.errorCode,
            error: `Post-merge deployment ${deploy.reason}`,
            actorId,
          });
        }
        if (deploy.outcome === 'error') {
          return this.onProviderError(row, deploy.error, {
            errorCode: 'VERIFY_DEPLOY_ERROR',
          });
        }
        if (deploy.outcome === 'pending') {
          return this.remainPending(row, gate, {
            deployPending: true,
            deployReason: deploy.reason,
          });
        }
      }
      if (settings.smokeCommand) {
        const smoke = await this.smokeGate(row, settings);
        gate.smoke = smoke.details;
        if (smoke.outcome === 'failed') {
          return this.finalize(row, {
            status: 'failed',
            gate,
            errorCode: 'VERIFY_SMOKE_FAILED',
            error: `Post-merge smoke failed: ${smoke.reason}`,
            actorId,
          });
        }
        if (smoke.outcome === 'timed_out') {
          return this.finalize(row, {
            status: 'timeout',
            gate,
            errorCode: 'VERIFY_SMOKE_TIMEOUT',
            error: `Post-merge smoke timed out: ${smoke.reason}`,
            actorId,
          });
        }
        if (smoke.outcome === 'pending') {
          return this.remainPending(row, gate, {
            smokePending: true,
            smokeReason: smoke.reason,
          });
        }
      }
      return this.finalize(row, { status: 'passed', gate, actorId });
    }
    if (gate.outcome === 'failed') {
      return this.finalize(row, {
        status: 'failed',
        gate,
        errorCode: 'VERIFY_FAILED',
        error: `Post-merge verification failed: ${gate.reason}`,
        actorId,
      });
    }
    return this.remainPending(row, gate);
  }

  /**
   * fg-114: evaluate the optional deploy-preview gate. A provider without a
   * deployments API fails closed; a provider read error keeps the row pending
   * and retryable until the deadline.
   */
  async deploymentGate(row, environment) {
    if (!providerSupportsDeployments(row.provider)) {
      return {
        outcome: 'failed',
        details: { environment, state: 'unsupported' },
        reason: 'provider does not support deployments',
        errorCode: 'VERIFY_DEPLOY_UNSUPPORTED',
      };
    }
    try {
      const result = await this.git.getDeploymentStatus(
        row.project_id,
        row.merge_commit_sha,
        environment,
        { provider: row.provider }
      );
      return summarizeDeployment(result, environment);
    } catch (error) {
      return { outcome: 'error', error };
    }
  }

  /**
   * fg-115: enqueue (or read) the smoke job and map its state. The backend
   * never runs the command; a queued/claimed job keeps verification pending.
   */
  async smokeGate(row, settings) {
    if (!row.base_branch || String(row.base_branch).trim() === '') {
      // A legacy/empty row has no branch to clone at the merge commit. Skip
      // rather than enqueue a job that can never succeed and open an incident.
      this.log.warn(
        `Skipping post-merge smoke for verification ${row.id}: no base branch`);
      return {
        outcome: 'skipped',
        details: { status: 'skipped', reason: 'no_base_branch' },
        reason: 'no_base_branch',
      };
    }
    let job = await this.smoke.findByVerification(row.id);
    if (!job) {
      job = await this.smoke.enqueue({
        verificationId: row.id,
        projectId: row.project_id,
        ticketId: row.ticket_id,
        provider: row.provider,
        mergeCommitSha: row.merge_commit_sha,
        baseBranch: row.base_branch,
        command: settings.smokeCommand,
        timeoutSeconds: settings.smokeTimeoutSeconds,
      });
    }
    const details = job ? {
      id: job.id,
      status: job.status,
      exitCode: job.exitCode == null ? null : job.exitCode,
    } : { status: 'missing' };
    if (!job || job.status === 'queued' || job.status === 'claimed') {
      return { outcome: 'pending', details, reason: 'smoke_pending' };
    }
    if (job.status === 'passed') {
      return { outcome: 'passed', details, reason: 'smoke_green' };
    }
    if (job.status === 'timed_out') {
      return { outcome: 'timed_out', details, reason: 'smoke_timed_out' };
    }
    return {
      outcome: 'failed',
      details,
      reason: job.error || `smoke exited ${job.exitCode == null ? 'unknown' : job.exitCode}`,
    };
  }

  async remainPending(row, gate, {
    deployPending = false,
    deployReason = null,
    smokePending = false,
    smokeReason = null,
  } = {}) {
    const deadline = Date.parse(row.deadline_at);
    if (Number.isFinite(deadline) && this.now() >= deadline) {
      if (smokePending && typeof this.smoke.expire === 'function') {
        try {
          await this.smoke.expire(row.id);
        } catch (error) {
          logger.warn(
            `Could not expire the merge smoke job for verification ${row.id}: ${error.message}`
          );
        }
      }
      const reason = smokeReason || deployReason || gate.reason;
      return this.finalize(row, {
        status: 'timeout',
        gate,
        errorCode: smokePending
          ? 'VERIFY_SMOKE_TIMEOUT'
          : (deployPending
            ? 'VERIFY_DEPLOY_TIMEOUT'
            : (gate.reason === 'no_checks_reported'
              ? 'VERIFY_NO_CHECKS'
              : 'VERIFY_TIMEOUT')),
        error: `Post-merge verification timed out: ${reason}`,
      });
    }
    const updated = await this.db.pool.query(
      `UPDATE merge_verifications
          SET checks = $2::jsonb, error_code = NULL, error = NULL,
              updated_at = NOW()
        WHERE id = $1 AND status = 'pending'
        RETURNING *`,
      [row.id, JSON.stringify(gate)]
    );
    if (updated.rows[0]) return mapRow(updated.rows[0]);
    const current = await this.db.pool.query(
      'SELECT * FROM merge_verifications WHERE id = $1', [row.id]);
    return mapRow(current.rows[0], await this.incidentFor(row.id));
  }

  async onProviderError(row, error, { errorCode = null } = {}) {
    const retryable = error && error.details
      ? error.details.retryable === true
      : false;
    const code = errorCode || (error && error.code ? String(error.code) : 'VERIFY_ERROR');
    const message = cleanText(error && error.message
      ? error.message
      : 'The provider checks could not be read');
    const deadline = Date.parse(row.deadline_at);
    if (Number.isFinite(deadline) && this.now() >= deadline) {
      return this.finalize(row, {
        status: 'timeout',
        gate: null,
        errorCode: code,
        error: message,
      });
    }
    const updated = await this.db.pool.query(
      `UPDATE merge_verifications
          SET error_code = $2, error = $3, updated_at = NOW()
        WHERE id = $1 AND status = 'pending'
        RETURNING *`,
      [row.id, code, message]
    );
    const current = updated.rows[0] || row;
    return {
      ...mapRow(current),
      retryable,
    };
  }

  async finalize(row, {
    status,
    gate = null,
    errorCode = null,
    error = null,
    actorId = null,
  }) {
    const failed = status === 'failed' || status === 'timeout';
    const reason = failed
      ? cleanText(
        `${errorCode || 'VERIFY_FAILED'}: ${error || 'post-merge verification failed'}`
      )
      : null;
    const severity = status === 'timeout' ? 'medium' : 'high';

    // Update the terminal status and insert the incident in one statement.
    // A transient incident failure rolls the status back, so the row stays
    // pending and the sweep retries. Only the statement that wins the
    // pending->terminal transition performs side effects; a concurrent loser
    // returns the terminal row without a second notification.
    const result = await this.db.pool.query(
      `WITH updated AS (
         UPDATE merge_verifications
            SET status = $2, checks = $3::jsonb, error_code = $4, error = $5,
                verified_at = NOW(), updated_at = NOW()
          WHERE id = $1 AND status = 'pending'
          RETURNING *
       ), incident AS (
         INSERT INTO merge_incidents
           (project_id, ticket_id, merge_queue_id, verification_id, provider,
            merge_commit_sha, status, reason, severity, checks)
         SELECT project_id, ticket_id, merge_queue_id, id, provider,
                merge_commit_sha, 'open', $6, $7, $8::jsonb
           FROM updated
          WHERE updated.status IN ('failed', 'timeout')
         ON CONFLICT (verification_id) DO NOTHING
         RETURNING *
       )
       SELECT updated.*,
              incident.id AS incident_id,
              incident.status AS incident_status,
              incident.reason AS incident_reason,
              incident.severity AS incident_severity,
              incident.checks AS incident_checks,
              incident.rollback_url AS incident_rollback_url,
              incident.rollback_commit_sha AS incident_rollback_commit_sha,
              incident.rollback_requested_at AS incident_rollback_requested_at,
              incident.rolled_back_at AS incident_rolled_back_at,
              incident.rollback_error AS incident_rollback_error,
              incident.notified_at AS incident_notified_at,
              incident.opened_at AS incident_opened_at
         FROM updated
         LEFT JOIN incident ON incident.verification_id = updated.id`,
      [
        row.id,
        status,
        gate ? JSON.stringify(gate) : null,
        errorCode,
        cleanText(error),
        reason,
        severity,
        gate ? JSON.stringify(gate) : null,
      ]
    );

    const finalRow = result.rows[0];
    if (finalRow) {
      this.recordVerificationMetric(status, finalRow.provider);
    }
    if (!finalRow) {
      // Lost the transition: another run already finalized the row. Its
      // winner owns the audit/notification side effects.
      const current = await this.db.pool.query(
        'SELECT * FROM merge_verifications WHERE id = $1', [row.id]);
      if (!current.rows[0]) {
        throw new NotFoundError('Merge verification not found');
      }
      return mapRow(current.rows[0], await this.incidentFor(row.id));
    }

    const incident = finalRow.incident_id ? incidentFromJoin(finalRow) : null;
    if (status === 'passed') {
      await this.recordAudit(finalRow, status, null, actorId);
      return mapRow(finalRow);
    }

    const audited = await this.recordAudit(
      finalRow, status, incident, actorId);
    // incident_id is set only when this statement inserted the incident; a
    // pre-existing incident was already notified by its creator.
    if (finalRow.incident_id) {
      const notified = await this.notify(finalRow, incident);
      // Mark only when both side effects succeeded. A crash or a failure
      // leaves notified_at NULL so the sweep retries the audit (deduped) and
      // the notification (guarded by an existing row).
      if (audited && notified && incident) {
        const marked = await this.markIncidentNotified(incident.id);
        if (marked) incident.notified_at = marked.notified_at;
      }
    }
    return mapRow(finalRow, incident);
  }

  async incidentFor(verificationId) {
    const { rows } = await this.db.pool.query(
      'SELECT * FROM merge_incidents WHERE verification_id = $1',
      [verificationId]
    );
    return rows[0] || null;
  }

  async recordAudit(row, outcome, incident, actorId = null) {
    try {
      await this.audit.recordMerge({
        projectId: row.project_id,
        ticketId: row.ticket_id,
        actorType: actorId == null ? 'system' : 'user',
        actorId,
        reason: `post-merge verification ${outcome}`,
        afterSha: row.merge_commit_sha,
        dedupeKey: `verify:${row.merge_queue_id}:${outcome}`,
        payload: {
          mergeQueueId: row.merge_queue_id || null,
          verification: {
            id: row.id,
            status: row.status,
            errorCode: row.error_code || null,
            reason: row.error || null,
            attempts: Number(row.attempts) || 0,
            checks: row.checks || null,
          },
          incidentId: incident ? incident.id : null,
        },
      });
      return true;
    } catch (error) {
      this.log.warn(
        `Post-merge verification audit failed for ${row.id}: ${error.message}`);
      return false;
    }
  }

  async notify(row, incident) {
    try {
      await this.notifications.createForMergeVerification(row, incident);
      return true;
    } catch (error) {
      this.log.warn(
        `Post-merge verification notification failed for ${row.id}: ${error.message}`);
      return false;
    }
  }

  async markIncidentNotified(incidentId) {
    const { rows } = await this.db.pool.query(
      `UPDATE merge_incidents
          SET notified_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND notified_at IS NULL
        RETURNING *`,
      [incidentId]
    );
    return rows[0] || null;
  }

  /**
   * Recover an incident whose audit/notification side effects were lost (for
   * example a crash between the atomic transition and the fan-out). The audit
   * is idempotent via its dedupe key; a notification row for the incident is
   * the guard against a second fan-out.
   */
  async reconcileIncidents({ projectId = null, limit = DEFAULT_LIMIT } = {}) {
    const { rows } = await this.db.pool.query(
      `SELECT i.*, v.status AS v_status, v.error_code AS v_error_code,
              v.error AS v_error, v.attempts AS v_attempts,
              v.checks AS v_checks
         FROM merge_incidents i
         JOIN merge_verifications v ON v.id = i.verification_id
        WHERE i.notified_at IS NULL
          AND i.status IN ('open', 'acknowledged', 'rollback_requested')
          AND i.opened_at > NOW() - INTERVAL '1 day'
          AND ($1::bigint IS NULL OR i.project_id = $1)
        ORDER BY i.opened_at ASC
        LIMIT $2`,
      [projectId == null ? null : Number(projectId), clampLimit(limit)]
    );
    let notified = 0;
    let errors = 0;
    for (const incident of rows) {
      const verification = {
        id: incident.verification_id,
        project_id: incident.project_id,
        ticket_id: incident.ticket_id,
        merge_queue_id: incident.merge_queue_id,
        provider: incident.provider,
        merge_commit_sha: incident.merge_commit_sha,
        status: incident.v_status,
        error_code: incident.v_error_code,
        error: incident.v_error,
        attempts: incident.v_attempts,
        checks: incident.v_checks,
      };
      try {
        const audited = await this.recordAudit(
          verification, verification.status, incident, null);
        if (!audited) {
          errors += 1;
          continue;
        }
        const existing = await this.db.pool.query(
          `SELECT 1 FROM notifications
            WHERE type = 'merge_verification_failed'
              AND payload->>'incidentId' = $1
            LIMIT 1`,
          [incident.id]
        );
        if (existing.rows.length === 0) {
          const ok = await this.notify(verification, incident);
          if (!ok) {
            errors += 1;
            continue;
          }
        }
        await this.markIncidentNotified(incident.id);
        notified += 1;
      } catch (error) {
        errors += 1;
        this.log.warn(
          `Post-merge incident recovery failed for ${incident.id}: ${error.message}`);
      }
    }
    return { notified, errors };
  }

  /**
   * Recover a merged queue row whose verification was never recorded (for
   * example a transient failure between markMerged and the verification
   * insert). Only enabled projects with a provider that can report commit
   * checks and a recorded merge SHA are eligible; the one-day window keeps a
   * newly enabled project from verifying old merges.
   */
  async reconcileMerged({ projectId = null, limit = DEFAULT_LIMIT } = {}) {
    const { rows } = await this.db.pool.query(
      `SELECT q.*
         FROM merge_queue q
         JOIN projects p ON p.id = q.project_id
        WHERE q.status = 'merged'
          AND p.deleted_at IS NULL
          AND p.post_merge_verify = TRUE
          AND q.provider IN ('github', 'gitlab')
          AND q.merge_commit_sha IS NOT NULL
          AND q.merged_at > NOW() - INTERVAL '1 day'
          AND ($1::bigint IS NULL OR q.project_id = $1)
          AND NOT EXISTS (
            SELECT 1 FROM merge_verifications v WHERE v.merge_queue_id = q.id
          )
        ORDER BY q.merged_at ASC
        LIMIT $2`,
      [projectId == null ? null : Number(projectId), clampLimit(limit)]
    );
    const verifications = [];
    let errors = 0;
    for (const entry of rows) {
      try {
        verifications.push(await this.start({
          projectId: entry.project_id,
          ticketId: entry.ticket_id,
          mergeQueueId: entry.id,
          provider: entry.provider,
          mergeCommitSha: entry.merge_commit_sha,
          baseBranch: entry.base_branch,
        }));
      } catch (error) {
        errors += 1;
        this.log.warn(
          `Post-merge verification reconcile failed for queue ${entry.id}: ${error.message}`);
      }
    }
    return {
      reconciled: verifications.filter(value => value && value.id).length,
      errors,
      verifications,
    };
  }

  /**
   * Run one verification pass for every due row (optionally one project) and
   * recover merged rows that have no verification row. A per-row failure
   * never aborts the sweep.
   */
  async sweep({
    projectId = null,
    limit = DEFAULT_LIMIT,
    maxBatches = MAX_SWEEP_BATCHES,
  } = {}) {
    const batchLimit = clampLimit(limit);
    const batches = clampBatches(maxBatches);
    const verifications = [];
    let errors = 0;
    let batchesRun = 0;
    // fg-69 (fg-36 D15): drain up to a bounded number of full batches per tick
    // instead of one, so a backlog does not outlive the verification deadline.
    for (let index = 0; index < batches; index += 1) {
      const { rows } = await this.db.pool.query(
        `SELECT id FROM merge_verifications
          WHERE status = 'pending' AND next_check_at <= NOW()
            AND ($1::bigint IS NULL OR project_id = $1)
          ORDER BY next_check_at ASC
          LIMIT $2`,
        [projectId == null ? null : Number(projectId), batchLimit]
      );
      if (rows.length === 0) break;
      batchesRun += 1;
      for (const row of rows) {
        try {
          verifications.push(await this.runOne(row.id));
        } catch (error) {
          errors += 1;
          this.log.warn(
            `Post-merge verification sweep failed for ${row.id}: ${error.message}`);
        }
      }
      if (rows.length < batchLimit) break;
    }
    const recovered = await this.reconcileMerged({ projectId, limit });
    const incidents = await this.reconcileIncidents({ projectId, limit });
    return {
      processed: verifications.length,
      errors: errors + recovered.errors + incidents.errors,
      batches: batchesRun,
      reconciled: recovered.reconciled,
      notified: incidents.notified,
      verifications: [...verifications, ...recovered.verifications],
    };
  }

  async verifyForTicket(projectId, ticketId, {
    provider = null,
    actorId = null,
  } = {}) {
    const { rows } = await this.db.pool.query(
      `SELECT * FROM merge_queue
        WHERE project_id = $1 AND ticket_id = $2 AND status = 'merged'
        ORDER BY merged_at DESC NULLS LAST, updated_at DESC
        LIMIT 1`,
      [projectId, ticketId]
    );
    const entry = rows[0];
    if (!entry) throw new ValidationError('No merged review to verify');
    if (!entry.merge_commit_sha) {
      throw new ValidationError('The merge has no recorded commit SHA');
    }

    const existing = await this.findByQueueId(entry.id);
    if (existing) {
      if (existing.status !== 'pending') return existing;
      return this.runOne(existing.id, { force: true, actorId });
    }
    return this.start({
      projectId,
      ticketId,
      mergeQueueId: entry.id,
      provider: entry.provider || provider,
      mergeCommitSha: entry.merge_commit_sha,
      baseBranch: entry.base_branch,
      actorId,
    });
  }
}

const instance = new PostMergeVerificationService();
module.exports = instance;
module.exports.PostMergeVerificationService = PostMergeVerificationService;
module.exports.summarize = summarize;
