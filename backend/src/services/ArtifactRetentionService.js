const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pool } = require('../db');
const logger = require('../utils/logger');

/**
 * fg-167 (fg-42 D8): bounded per-project artifact retention.
 *
 * Only projects with an explicit harness_privacy_policies row where
 * artifact_retention_enabled = TRUE are considered. The cleanup covers stored
 * project artifacts that are not already handled by event retention (fg-41)
 * or on-disk workspace deletion (fg-44/fg-58):
 *
 * - ticket_attachments rows and their files under uploads/tickets/<ticketId>/
 * - QA verification report summary/evidence payloads (rows retained)
 * - repo profile validation result/error outputs (rows retained)
 * - finished eval runs and their cascading eval_tasks reports
 * - checkpoints of terminal harness runs (never running runs)
 *
 * Every query is project-scoped and parameterised; batches are capped per
 * class and pass. Failures are isolated per project/class/row so a partial
 * failure never deletes another project's data or hides what happened.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_INTERVAL_SECONDS = 6 * 60 * 60;
const MIN_INTERVAL_SECONDS = 60;
const MAX_INTERVAL_SECONDS = 7 * 24 * 60 * 60;
const DEFAULT_BATCH_SIZE = 500;
const MAX_BATCH_SIZE = 1000;
const DEFAULT_MAX_BATCHES = 20;
const MAX_MAX_BATCHES = 100;
const DEFAULT_MAX_PROJECTS = 100;
const MAX_MAX_PROJECTS = 1000;
const DEFAULT_UPLOAD_DIR = path.join(__dirname, '../../uploads/tickets');

const ARTIFACT_CLASSES = Object.freeze([
  'ticketAttachments',
  'qaEvidence',
  'repoProfileValidationResults',
  'evalReports',
  'harnessCheckpoints',
]);

function clampInt(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

function parseEnvInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(String(raw).trim());
  if (!Number.isFinite(parsed)) return fallback;
  return Math.floor(parsed);
}

function resolveIntervalMs() {
  const seconds = parseEnvInt('ARTIFACT_RETENTION_INTERVAL_SECONDS', DEFAULT_INTERVAL_SECONDS);
  if (seconds <= 0) return 0;
  return clampInt(seconds, DEFAULT_INTERVAL_SECONDS, MIN_INTERVAL_SECONDS, MAX_INTERVAL_SECONDS)
    * 1000;
}

function resolveBatchSize() {
  return clampInt(
    parseEnvInt('ARTIFACT_RETENTION_BATCH_SIZE', DEFAULT_BATCH_SIZE),
    DEFAULT_BATCH_SIZE,
    1,
    MAX_BATCH_SIZE
  );
}

function resolveMaxBatches() {
  return clampInt(
    parseEnvInt('ARTIFACT_RETENTION_MAX_BATCHES', DEFAULT_MAX_BATCHES),
    DEFAULT_MAX_BATCHES,
    1,
    MAX_MAX_BATCHES
  );
}

function resolveMaxProjects() {
  return clampInt(
    parseEnvInt('ARTIFACT_RETENTION_MAX_PROJECTS', DEFAULT_MAX_PROJECTS),
    DEFAULT_MAX_PROJECTS,
    1,
    MAX_MAX_PROJECTS
  );
}

function resolveRetentionDays(value, field = 'retentionDays') {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 3650) {
    throw new TypeError(`${field} must be an integer between 1 and 3650`);
  }
  return parsed;
}

/**
 * Resolve the on-disk attachment path safely. The attachment directory is
 * keyed by ticket id and the stored file is reduced to its basename so a
 * tampered stored_path can never escape uploads/tickets/<ticketId>/.
 */
function resolveAttachmentFilePath(uploadDir, ticketId, storedPath) {
  const ticket = String(ticketId);
  if (!/^[1-9]\d*$/.test(ticket)) {
    throw new Error('invalid ticket id for attachment path');
  }
  if (typeof storedPath !== 'string' || storedPath.trim() === '') {
    throw new Error('missing stored attachment path');
  }
  const normalized = storedPath.replace(/\\/g, '/');
  if (normalized.split('/').includes('..')) {
    throw new Error('attachment path traversal rejected');
  }
  if (normalized.includes('\0')) {
    throw new Error('attachment path contains NUL');
  }
  const filename = path.posix.basename(normalized);
  if (!filename || filename === '.' || filename === '..') {
    throw new Error('attachment filename is invalid');
  }
  const root = path.resolve(uploadDir);
  const ticketDir = path.resolve(root, ticket);
  if (!ticketDir.startsWith(`${root}${path.sep}`)) {
    throw new Error('attachment ticket directory escapes upload root');
  }
  const candidate = path.resolve(ticketDir, filename);
  if (!candidate.startsWith(`${ticketDir}${path.sep}`)) {
    throw new Error('attachment file escapes ticket directory');
  }
  return candidate;
}

function emptyCounts() {
  return Object.fromEntries(ARTIFACT_CLASSES.map((name) => [name, 0]));
}

class ArtifactRetentionService {
  constructor({
    db = pool,
    fsModule = fs,
    uploadDir = DEFAULT_UPLOAD_DIR,
    log = logger,
  } = {}) {
    this.db = db;
    this.fs = fsModule;
    this.uploadDir = uploadDir;
    this.log = log;
    this._projectCursor = null;
    this._attachmentCursors = new Map();
  }

  async _loadProjects({ maxProjects, projectId = null, afterProjectId = null }) {
    if (projectId !== null && projectId !== undefined) {
      const id = Number(projectId);
      if (!Number.isInteger(id) || id <= 0) {
        throw new TypeError('projectId must be a positive integer');
      }
      const result = await this.db.query(
        `SELECT project_id, artifact_retention_days
           FROM harness_privacy_policies
          WHERE project_id = $1
            AND artifact_retention_enabled = TRUE
            AND artifact_retention_days BETWEEN 1 AND 3650`,
        [id]
      );
      return { rows: result.rows || [], truncated: false };
    }
    // Fetch one extra row so truncation is detected without a second query.
    const fetchLimit = maxProjects + 1;
    let result;
    if (afterProjectId === null || afterProjectId === undefined) {
      result = await this.db.query(
        `SELECT project_id, artifact_retention_days
           FROM harness_privacy_policies
          WHERE artifact_retention_enabled = TRUE
            AND artifact_retention_days BETWEEN 1 AND 3650
          ORDER BY project_id ASC
          LIMIT $1`,
        [fetchLimit]
      );
    } else {
      result = await this.db.query(
        `SELECT project_id, artifact_retention_days
           FROM harness_privacy_policies
          WHERE artifact_retention_enabled = TRUE
            AND artifact_retention_days BETWEEN 1 AND 3650
            AND project_id > $1
          ORDER BY project_id ASC
          LIMIT $2`,
        [afterProjectId, fetchLimit]
      );
    }
    const rows = result.rows || [];
    const truncated = rows.length > maxProjects;
    return {
      rows: truncated ? rows.slice(0, maxProjects) : rows,
      truncated,
    };
  }

  async _runBoundedBatches(executeBatch, { batchSize, maxBatches }) {
    let count = 0;
    let failures = 0;
    let batches = 0;
    let lastCount = 0;
    while (batches < maxBatches) {
      const result = await executeBatch();
      batches += 1;
      lastCount = result.count || 0;
      count += lastCount;
      failures += result.failures || 0;
      if ((result.scanned ?? lastCount) < batchSize) break;
      if (lastCount === 0 && (result.failures || 0) > 0) break;
    }
    return {
      count,
      failures,
      batches,
      capped: batches === maxBatches && lastCount === batchSize,
    };
  }

  async _cleanupTicketAttachments(projectId, cutoff, { batchSize, maxBatches }) {
    let deleted = 0;
    let failures = 0;
    let batches = 0;
    let lastScanned = 0;
    // Rows that fail validation/symlink/unlink checks stay in the table. A
    // keyset cursor on (created_at, id) advances past them so a poison row
    // cannot head-of-line block later eligible rows. The cursor resumes across
    // passes when a pass is capped, and resets once the end is reached.
    let cursor = this._attachmentCursors.get(projectId) || null;
    while (batches < maxBatches) {
      const params = [projectId, cutoff.toISOString(), batchSize];
      let sql = `SELECT ta.id, ta.ticket_id, ta.stored_path, ta.created_at
                   FROM ticket_attachments ta
                   JOIN tickets t ON t.id = ta.ticket_id
                  WHERE t.project_id = $1
                    AND ta.created_at < $2
                  ORDER BY ta.created_at ASC, ta.id ASC
                  LIMIT $3`;
      if (cursor) {
        sql = `SELECT ta.id, ta.ticket_id, ta.stored_path, ta.created_at
                 FROM ticket_attachments ta
                 JOIN tickets t ON t.id = ta.ticket_id
                WHERE t.project_id = $1
                  AND ta.created_at < $2
                  AND (ta.created_at, ta.id) > ($4, $5)
                ORDER BY ta.created_at ASC, ta.id ASC
                LIMIT $3`;
        params.push(cursor.createdAt, cursor.id);
      }
      const rowsResult = await this.db.query(sql, params);
      const rows = rowsResult.rows || [];
      if (rows.length === 0) {
        if (cursor) {
          cursor = null;
          this._attachmentCursors.delete(projectId);
        }
        break;
      }
      batches += 1;
      lastScanned = rows.length;

      for (const row of rows) {
        let filePath;
        try {
          filePath = resolveAttachmentFilePath(this.uploadDir, row.ticket_id, row.stored_path);
        } catch {
          failures += 1;
          continue;
        }
        try {
          let stat = null;
          try {
            stat = this.fs.lstatSync(filePath);
          } catch (statError) {
            if (!statError || statError.code !== 'ENOENT') throw statError;
          }
          if (stat && typeof stat.isSymbolicLink === 'function' && stat.isSymbolicLink()) {
            failures += 1;
            continue;
          }
          if (stat) this.fs.unlinkSync(filePath);
        } catch {
          failures += 1;
          continue;
        }
        try {
          const removal = await this.db.query(
            `DELETE FROM ticket_attachments ta
              USING tickets t
              WHERE ta.id = $1
                AND ta.ticket_id = t.id
                AND t.project_id = $2
                AND ta.created_at < $3
              RETURNING ta.id`,
            [row.id, projectId, cutoff.toISOString()]
          );
          if ((removal.rowCount || 0) > 0) {
            deleted += 1;
          }
        } catch {
          failures += 1;
        }
      }

      const lastRow = rows[rows.length - 1];
      if (rows.length < batchSize) {
        cursor = null;
        this._attachmentCursors.delete(projectId);
        break;
      }
      cursor = { createdAt: lastRow.created_at, id: lastRow.id };
      this._attachmentCursors.set(projectId, cursor);
    }
    return {
      count: deleted,
      failures,
      batches,
      capped: batches === maxBatches && lastScanned === batchSize,
    };
  }

  async _cleanupQaEvidence(projectId, cutoff, options) {
    return this._runBoundedBatches(async () => {
      const result = await this.db.query(
        `UPDATE qa_verifications
            SET summary = NULL,
                evidence = '{}'::jsonb
          WHERE id IN (
            SELECT id
              FROM qa_verifications
             WHERE project_id = $1
               AND status IN ('completed', 'failed', 'cancelled')
               AND COALESCE(completed_at, updated_at, created_at) < $2
               AND (summary IS NOT NULL OR evidence <> '{}'::jsonb)
             ORDER BY COALESCE(completed_at, updated_at, created_at) ASC, id ASC
             LIMIT $3
          )
          RETURNING id`,
        [projectId, cutoff.toISOString(), options.batchSize]
      );
      return { count: result.rowCount || (result.rows || []).length };
    }, options);
  }

  async _cleanupRepoProfileValidationResults(projectId, cutoff, options) {
    return this._runBoundedBatches(async () => {
      const result = await this.db.query(
        `UPDATE repo_profile_validations
            SET result = '{}'::jsonb,
                error = NULL
          WHERE id IN (
            SELECT id
              FROM repo_profile_validations
             WHERE project_id = $1
               AND status IN ('succeeded', 'failed')
               AND COALESCE(finished_at, created_at) < $2
               AND (result <> '{}'::jsonb OR error IS NOT NULL)
             ORDER BY COALESCE(finished_at, created_at) ASC, id ASC
             LIMIT $3
          )
          RETURNING id`,
        [projectId, cutoff.toISOString(), options.batchSize]
      );
      return { count: result.rowCount || (result.rows || []).length };
    }, options);
  }

  async _cleanupEvalReports(projectId, cutoff, options) {
    return this._runBoundedBatches(async () => {
      const result = await this.db.query(
        `DELETE FROM eval_runs
          WHERE id IN (
            SELECT id
              FROM eval_runs
             WHERE project_id = $1
               AND finished_at IS NOT NULL
               AND finished_at < $2
             ORDER BY finished_at ASC, id ASC
             LIMIT $3
          )
          RETURNING id`,
        [projectId, cutoff.toISOString(), options.batchSize]
      );
      return { count: result.rowCount || (result.rows || []).length };
    }, options);
  }

  async _cleanupHarnessCheckpoints(projectId, cutoff, options) {
    return this._runBoundedBatches(async () => {
      const result = await this.db.query(
        `DELETE FROM harness_checkpoints
          WHERE id IN (
            SELECT hc.id
              FROM harness_checkpoints hc
              JOIN harness_runs r ON r.id = hc.run_id
              JOIN tickets t ON t.id = r.ticket_id
             WHERE t.project_id = $1
               AND r.status IN ('succeeded', 'failed', 'dead_letter', 'budget_exceeded')
               AND hc.created_at < $2
             ORDER BY hc.created_at ASC, hc.id ASC
             LIMIT $3
          )
          RETURNING id`,
        [projectId, cutoff.toISOString(), options.batchSize]
      );
      return { count: result.rowCount || (result.rows || []).length };
    }, options);
  }

  _cleanupMethods() {
    return {
      ticketAttachments: (projectId, cutoff, options) => this._cleanupTicketAttachments(
        projectId,
        cutoff,
        options
      ),
      qaEvidence: (projectId, cutoff, options) => this._cleanupQaEvidence(
        projectId,
        cutoff,
        options
      ),
      repoProfileValidationResults: (projectId, cutoff, options) => (
        this._cleanupRepoProfileValidationResults(projectId, cutoff, options)
      ),
      evalReports: (projectId, cutoff, options) => this._cleanupEvalReports(
        projectId,
        cutoff,
        options
      ),
      harnessCheckpoints: (projectId, cutoff, options) => this._cleanupHarnessCheckpoints(
        projectId,
        cutoff,
        options
      ),
    };
  }

  async recordCleanupAudit({ projectId, retentionDays, cutoff, deleted, failures, capped }) {
    await this.db.query(
      `INSERT INTO harness_events
         (event_id, trace_id, project_id, type, payload)
       VALUES ($1, $2, $3, 'audit.privacy', $4::jsonb)`,
      [
        crypto.randomUUID(),
        crypto.randomUUID(),
        projectId,
        JSON.stringify({
          action: 'artifact_retention_cleanup',
          retentionDays,
          cutoff: cutoff.toISOString(),
          deleted,
          failures,
          capped,
        }),
      ]
    );
  }

  async recordProjectTruncationAudit({
    projectId,
    maxProjects,
    projectsProcessed,
    nextProjectCursor,
  }) {
    await this.db.query(
      `INSERT INTO harness_events
         (event_id, trace_id, project_id, type, payload)
       VALUES ($1, $2, $3, 'audit.privacy', $4::jsonb)`,
      [
        crypto.randomUUID(),
        crypto.randomUUID(),
        projectId,
        JSON.stringify({
          action: 'artifact_retention_projects_truncated',
          maxProjects,
          projectsProcessed,
          nextProjectCursor,
        }),
      ]
    );
  }

  async cleanupProject({
    projectId,
    retentionDays,
    now = new Date(),
    batchSize = resolveBatchSize(),
    maxBatches = resolveMaxBatches(),
  }) {
    const id = Number(projectId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new TypeError('projectId must be a positive integer');
    }
    const days = resolveRetentionDays(retentionDays);
    const at = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(at.getTime())) throw new TypeError('now must be a valid date');
    const batch = clampInt(batchSize, DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
    const cap = clampInt(maxBatches, DEFAULT_MAX_BATCHES, 1, MAX_MAX_BATCHES);
    const cutoff = new Date(at.getTime() - days * DAY_MS);
    const options = { batchSize: batch, maxBatches: cap };
    const deleted = emptyCounts();
    const failures = emptyCounts();
    const caps = {};
    let projectCapped = false;

    for (const [name, run] of Object.entries(this._cleanupMethods())) {
      try {
        const result = await run(id, cutoff, options);
        deleted[name] = result.count || 0;
        failures[name] = result.failures || 0;
        caps[name] = Boolean(result.capped);
        if (result.capped) projectCapped = true;
      } catch (error) {
        failures[name] = Math.max(1, failures[name] || 0);
        caps[name] = false;
        this.log.error(
          `Artifact retention ${name} failed for project ${id}: ${error.message}`
        );
      }
    }

    const countedDeleted = Object.values(deleted).reduce((sum, value) => sum + value, 0);
    const countedFailures = Object.values(failures).reduce((sum, value) => sum + value, 0);
    const result = {
      projectId: id,
      retentionDays: days,
      cutoff,
      deleted,
      failures,
      capped: caps,
      auditFailed: false,
    };

    if (countedDeleted > 0 || countedFailures > 0 || projectCapped) {
      try {
        await this.recordCleanupAudit({
          projectId: id,
          retentionDays: days,
          cutoff,
          deleted,
          failures,
          capped: projectCapped,
        });
      } catch (error) {
        result.auditFailed = true;
        this.log.error(
          `Artifact retention audit failed for project ${id}: ${error.message}`
        );
      }
    }
    return result;
  }

  /**
   * Run one bounded pass over at most maxProjects projects with explicit
   * opt-in artifact retention. Project selection rotates via a persistent
   * keyset cursor so opt-in projects beyond the cap are processed on later
   * passes; truncation is reported in the summary and audited. A top-level
   * query failure propagates (fail closed, no deletion); per-project/class/row
   * failures are isolated.
   */
  async runOnce({
    now = new Date(),
    batchSize = resolveBatchSize(),
    maxBatches = resolveMaxBatches(),
    maxProjects = resolveMaxProjects(),
    projectId = null,
  } = {}) {
    const at = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(at.getTime())) throw new TypeError('now must be a valid date');
    const batch = clampInt(batchSize, DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
    const cap = clampInt(maxBatches, DEFAULT_MAX_BATCHES, 1, MAX_MAX_BATCHES);
    const projectsCap = clampInt(maxProjects, DEFAULT_MAX_PROJECTS, 1, MAX_MAX_PROJECTS);
    const explicitProject = projectId !== null && projectId !== undefined;
    const afterProjectId = explicitProject ? null : this._projectCursor;
    const { rows, truncated } = await this._loadProjects({
      maxProjects: projectsCap,
      projectId,
      afterProjectId,
    });
    let nextProjectCursor = null;
    if (!explicitProject) {
      if (truncated && rows.length > 0) {
        const lastRow = rows[rows.length - 1];
        nextProjectCursor = Number(lastRow.project_id);
        this._projectCursor = nextProjectCursor;
      } else {
        this._projectCursor = null;
      }
    }

    const summary = {
      projectsProcessed: 0,
      projectsFailed: 0,
      projects: [],
      deleted: emptyCounts(),
      failures: emptyCounts(),
      capped: false,
      maxProjects: projectsCap,
      projectsTruncated: truncated,
      nextProjectCursor,
      truncationAuditFailed: false,
    };

    for (const row of rows) {
      const id = Number(row.project_id);
      const days = Number(row.artifact_retention_days);
      if (!Number.isInteger(id) || id <= 0
          || !Number.isInteger(days) || days < 1 || days > 3650) {
        continue;
      }
      try {
        const result = await this.cleanupProject({
          projectId: id,
          retentionDays: days,
          now: at,
          batchSize: batch,
          maxBatches: cap,
        });
        summary.projects.push(result);
        summary.projectsProcessed += 1;
        for (const name of ARTIFACT_CLASSES) {
          summary.deleted[name] += result.deleted[name] || 0;
          summary.failures[name] += result.failures[name] || 0;
        }
        if (Object.values(result.capped).some(Boolean)) summary.capped = true;
        if (result.auditFailed) summary.projectsFailed += 1;
      } catch (error) {
        summary.projectsFailed += 1;
        this.log.error(
          `Artifact retention pass failed for project ${id}: ${error.message}`
        );
      }
    }

    if (truncated && rows.length > 0) {
      try {
        await this.recordProjectTruncationAudit({
          projectId: Number(rows[rows.length - 1].project_id),
          maxProjects: projectsCap,
          projectsProcessed: summary.projectsProcessed,
          nextProjectCursor,
        });
      } catch (error) {
        summary.truncationAuditFailed = true;
        this.log.error(
          `Artifact retention truncation audit failed: ${error.message}`
        );
      }
    }

    return summary;
  }

  start({
    intervalMs = resolveIntervalMs(),
    log = this.log,
  } = {}) {
    if (!intervalMs || Number(intervalMs) <= 0) {
      log.info('Artifact retention disabled (ARTIFACT_RETENTION_INTERVAL_SECONDS=0)');
      return () => {};
    }
    const interval = Math.max(
      MIN_INTERVAL_SECONDS * 1000,
      Math.min(MAX_INTERVAL_SECONDS * 1000, Number(intervalMs) || DEFAULT_INTERVAL_SECONDS * 1000)
    );
    const cadence = {
      intervalSeconds: interval / 1000,
      batchSize: resolveBatchSize(),
      maxBatches: resolveMaxBatches(),
      maxProjects: resolveMaxProjects(),
    };
    log.info(
      'Artifact retention scheduled: '
        + `interval=${cadence.intervalSeconds}s `
        + `batch=${cadence.batchSize} `
        + `maxBatches=${cadence.maxBatches} `
        + `maxProjects=${cadence.maxProjects}`,
      cadence
    );
    const tick = () => {
      this.runOnce().then((result) => {
        const deleted = Object.values(result.deleted).reduce((sum, value) => sum + value, 0);
        const failures = Object.values(result.failures).reduce((sum, value) => sum + value, 0);
        if (deleted > 0 || failures > 0 || result.projectsFailed > 0
            || result.projectsTruncated || result.truncationAuditFailed) {
          log.info(
            'Artifact retention pass completed: '
              + `projects=${result.projectsProcessed} `
              + `deleted=${deleted} `
              + `failures=${failures} `
              + `projectsFailed=${result.projectsFailed} `
              + `capped=${result.capped} `
              + `projectsTruncated=${result.projectsTruncated} `
              + `nextProjectCursor=${result.nextProjectCursor}`,
            { deleted: result.deleted, failures: result.failures }
          );
        }
      }).catch((error) => {
        log.error('Artifact retention pass failed:', error.message);
      });
    };
    tick();
    const timer = setInterval(tick, interval);
    if (timer && typeof timer.unref === 'function') timer.unref();
    return () => clearInterval(timer);
  }
}

const instance = new ArtifactRetentionService();

module.exports = instance;
module.exports.ArtifactRetentionService = ArtifactRetentionService;
module.exports.resolveAttachmentFilePath = resolveAttachmentFilePath;
module.exports.ARTIFACT_CLASSES = ARTIFACT_CLASSES;
module.exports.resolveIntervalMs = resolveIntervalMs;
module.exports.resolveBatchSize = resolveBatchSize;
module.exports.resolveMaxBatches = resolveMaxBatches;
module.exports.resolveMaxProjects = resolveMaxProjects;
module.exports.DEFAULT_INTERVAL_SECONDS = DEFAULT_INTERVAL_SECONDS;
module.exports.DEFAULT_BATCH_SIZE = DEFAULT_BATCH_SIZE;
module.exports.DEFAULT_MAX_BATCHES = DEFAULT_MAX_BATCHES;
module.exports.DEFAULT_MAX_PROJECTS = DEFAULT_MAX_PROJECTS;
module.exports.DEFAULT_UPLOAD_DIR = DEFAULT_UPLOAD_DIR;
