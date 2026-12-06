const { pool } = require('../db');
const { redactText } = require('../utils/harnessRedaction');
const logger = require('../utils/logger');

/**
 * fg-115 (fg-36 D13b): the agent queue for a post-merge smoke command.
 *
 * The backend never executes project code. It records one job per merge
 * verification, an agent claims it under a lease, runs the command in its
 * sandbox at the merge commit, and reports a bounded, redacted result. The
 * verifier reads the terminal row and opens the usual incident.
 */

const DEFAULT_LEASE_SECONDS = 900;
const MIN_LEASE_SECONDS = 30;
const MAX_LEASE_SECONDS = 86400;
const MAX_OUTPUT_CHARS = 8000;
const TERMINAL = new Set(['passed', 'failed', 'timed_out']);

function clampLease(value) {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_LEASE_SECONDS;
  return Math.max(MIN_LEASE_SECONDS, Math.min(MAX_LEASE_SECONDS, parsed));
}

function cleanOutput(value) {
  if (value === null || value === undefined) return null;
  const text = redactText(String(value));
  return text.length > MAX_OUTPUT_CHARS
    ? `${text.slice(0, MAX_OUTPUT_CHARS)}…`
    : text;
}

function cleanError(value) {
  if (value === null || value === undefined) return null;
  const text = redactText(String(value));
  return text.length > 1000 ? `${text.slice(0, 1000)}…` : text;
}

function mapRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    verificationId: row.verification_id,
    projectId: Number(row.project_id),
    ticketId: Number(row.ticket_id),
    provider: row.provider,
    mergeCommitSha: row.merge_commit_sha,
    baseBranch: row.base_branch || null,
    command: row.command,
    timeoutSeconds: Number(row.timeout_seconds),
    status: row.status,
    runtimeId: row.runtime_id || null,
    leaseUntil: row.lease_until || null,
    exitCode: row.exit_code == null ? null : Number(row.exit_code),
    output: row.output || null,
    error: row.error || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at || null,
    finishedAt: row.finished_at || null,
  };
}

class MergeSmokeService {
  constructor(options = {}) {
    this.db = options.db || { pool };
    this.log = options.log || logger;
  }

  async enqueue({
    verificationId,
    projectId,
    ticketId,
    provider,
    mergeCommitSha,
    baseBranch = null,
    command,
    timeoutSeconds = 600,
  }) {
    if (!verificationId || !projectId || !ticketId || !mergeCommitSha) {
      throw new Error('smoke job is missing verification or merge identity');
    }
    const text = command == null ? '' : String(command).trim();
    if (!text) throw new Error('smoke job has no command');
    const timeout = Math.max(30, Math.min(86400, parseInt(timeoutSeconds, 10) || 600));
    const inserted = await this.db.pool.query(
      `INSERT INTO merge_smoke_jobs
         (verification_id, project_id, ticket_id, provider, merge_commit_sha,
          base_branch, command, timeout_seconds, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'queued')
       ON CONFLICT (verification_id) DO NOTHING
       RETURNING *`,
      [verificationId, projectId, ticketId, provider || 'github', mergeCommitSha,
        baseBranch || null, text.slice(0, 500), timeout]
    );
    if (inserted.rows[0]) return mapRow(inserted.rows[0]);
    return this.findByVerification(verificationId);
  }

  async findByVerification(verificationId) {
    const { rows } = await this.db.pool.query(
      'SELECT * FROM merge_smoke_jobs WHERE verification_id = $1',
      [verificationId]
    );
    return mapRow(rows[0]);
  }

  async claimNext(projectId, runtimeId, leaseSeconds = DEFAULT_LEASE_SECONDS) {
    const { rows } = await this.db.pool.query(
      `WITH candidate AS (
         SELECT j.id
           FROM merge_smoke_jobs j
           JOIN merge_verifications v ON v.id = j.verification_id
          WHERE j.project_id = $1
            AND v.status = 'pending'
            AND (j.status = 'queued'
                 OR (j.status = 'claimed' AND j.lease_until < NOW()))
          ORDER BY j.created_at ASC
          LIMIT 1
          FOR UPDATE OF j SKIP LOCKED
       )
       UPDATE merge_smoke_jobs j
          SET status = 'claimed',
              runtime_id = $2,
              lease_until = NOW() + (GREATEST($3::int, j.timeout_seconds + 60)
                * INTERVAL '1 second'),
              started_at = COALESCE(j.started_at, NOW()),
              updated_at = NOW()
         FROM candidate
        WHERE j.id = candidate.id
        RETURNING j.*`,
      [projectId, runtimeId, clampLease(leaseSeconds)]
    );
    return mapRow(rows[0]);
  }

  /**
   * fg-115: retire a queued job once the verifier has given up on it. Without
   * this, a job whose verification timed out could still be claimed later.
   * A claimed job is left alone; it already has an agent and will finish.
   */
  async expire(verificationId) {
    const { rows } = await this.db.pool.query(
      `UPDATE merge_smoke_jobs
          SET status = 'timed_out',
              error = COALESCE(error,
                'verification deadline reached before an agent ran the smoke command'),
              finished_at = NOW(), updated_at = NOW()
        WHERE verification_id = $1 AND status = 'queued'
        RETURNING *`,
      [verificationId]
    );
    return rows.map(mapRow);
  }

  async finish(jobId, runtimeId, {
    projectId,
    status,
    exitCode = null,
    output = null,
    error = null,
  } = {}) {
    if (!TERMINAL.has(status)) {
      throw new Error('smoke job status must be passed, failed or timed_out');
    }
    if (projectId === null || projectId === undefined) {
      throw new Error('smoke job project is required');
    }
    const normalizedExit = exitCode === null || exitCode === undefined || exitCode === ''
      ? null
      : (Number.isFinite(Number(exitCode)) ? Number(exitCode) : null);
    const { rows } = await this.db.pool.query(
      `UPDATE merge_smoke_jobs
          SET status = $3, exit_code = $4, output = $5, error = $6,
              finished_at = NOW(), updated_at = NOW(), lease_until = NULL
        WHERE id = $1 AND runtime_id = $2 AND project_id = $7
          AND status = 'claimed'
        RETURNING *`,
      [jobId, runtimeId, status, normalizedExit, cleanOutput(output),
        cleanError(error), projectId]
    );
    if (rows[0]) return mapRow(rows[0]);
    const { rows: current } = await this.db.pool.query(
      'SELECT * FROM merge_smoke_jobs WHERE id = $1 AND project_id = $2',
      [jobId, projectId]
    );
    const row = current[0];
    if (row && String(row.runtime_id) === String(runtimeId)
      && TERMINAL.has(row.status)) {
      return mapRow(row);
    }
    if (!row) return null;
    throw new Error('smoke job is not claimed by this runtime');
  }
}

const service = new MergeSmokeService();
module.exports = service;
module.exports.MergeSmokeService = MergeSmokeService;
module.exports.mapRow = mapRow;
