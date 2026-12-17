const crypto = require('crypto');
const { pool } = require('../db');
const { encrypt, decrypt } = require('../utils/crypto');
const { redactText } = require('../utils/harnessRedaction');
const logger = require('../utils/logger');
const PermissionService = require('./PermissionService');
const { JenkinsClient } = require('./JenkinsClient');
const { isValidJobPath, ciWebhookPayloadSchema } = require('../validators/ci');
const {
  NotFoundError,
  ForbiddenError,
  ValidationError,
  ConflictError,
  UnauthorizedError,
} = require('../errors/HttpError');

const JENKINS_PROVIDER = 'jenkins';
const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;
const STATUSES = Object.freeze([
  'queued', 'running', 'success', 'failure', 'unstable', 'aborted', 'error',
]);

function featureEnabled() {
  const value = process.env.CI_INTEGRATION_ENABLED;
  return value === true || value === 'true' || value === '1';
}

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function normalizedSha(value, field = 'sha') {
  if (typeof value !== 'string' || !SHA_RE.test(value.trim())) {
    throw new ValidationError(`${field} must be a full commit SHA`);
  }
  return value.trim().toLowerCase();
}

function normalizedJob(value, field = 'job') {
  if (!isValidJobPath(value)) {
    throw new ValidationError(`${field} must be a valid Jenkins job path`);
  }
  return value.trim();
}

function parseRequiredChecks(value) {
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

function checkState(status) {
  if (status === 'success') return 'success';
  if (status === 'queued' || status === 'running') return 'pending';
  return 'failure';
}

function buildCheck(build, checkName) {
  if (!build) {
    return {
      name: checkName,
      state: 'failure',
      status: 'missing',
      missing: true,
      buildId: null,
      buildNumber: null,
      headSha: null,
    };
  }
  return {
    name: checkName,
    state: checkState(build.status),
    status: build.status,
    missing: false,
    buildId: String(build.id),
    buildNumber: build.build_number == null ? null : Number(build.build_number),
    headSha: build.head_sha,
    jobPath: build.job_path,
  };
}

function normalizeConfigRow(row) {
  if (!row) return null;
  return {
    projectId: row.project_id == null ? null : String(row.project_id),
    provider: row.provider,
    baseUrl: row.base_url,
    username: row.username,
    allowedJobs: Array.isArray(row.allowed_jobs) ? row.allowed_jobs : [],
    defaultJob: row.default_job,
    checkName: row.check_name,
    requiredCheck: row.required_check === true,
    enabled: row.enabled === true,
    tokenConfigured: Boolean(row.api_token_encrypted),
    webhookConfigured: Boolean(row.webhook_secret_encrypted),
    configured: true,
  };
}

class CiIntegrationService {
  constructor({
    db = pool,
    client = new JenkinsClient(),
    log = logger,
  } = {}) {
    this.db = db;
    this.client = client;
    this.log = log;
  }

  featureEnabled() {
    return featureEnabled();
  }

  async requireProject(projectId) {
    const id = positiveId(projectId, 'projectId');
    const result = await this.db.query(
      'SELECT id, owner_id, name, base_branch, merge_checks_required FROM projects WHERE id = $1',
      [id]
    );
    if (!result.rows[0]) throw new NotFoundError('Project not found');
    return result.rows[0];
  }

  async assertProjectManager(user, projectId) {
    // Membership first: a global project_admin must still belong to this
    // project before touching stored Jenkins credentials or testing them.
    const project = await this.assertProjectMember(user, projectId);
    if (user?.role === 'super_admin') return project;
    const userId = user?.userId ?? user?.id ?? null;
    if (userId != null && String(project.owner_id) === String(userId)) return project;
    const role = user?.role || 'user';
    const hasPermission = await PermissionService.hasPermission(
      role,
      'PROJECT_MANAGE_MEMBERS'
    );
    if (!hasPermission) {
      throw new ForbiddenError('Only the project owner or an administrator can manage CI');
    }
    return project;
  }

  async assertProjectMember(user, projectId) {
    const project = await this.requireProject(projectId);
    if (user?.role === 'super_admin') return project;
    const userId = user?.userId ?? user?.id ?? null;
    if (userId == null) throw new ForbiddenError('Project member access required');
    if (String(project.owner_id) === String(userId)) return project;
    const member = await this.db.query(
      'SELECT 1 FROM project_memberships WHERE project_id = $1 AND user_id = $2',
      [project.id, userId]
    );
    if (!member.rows[0]) throw new ForbiddenError('Project member access required');
    return project;
  }

  async loadConfigRow(projectId, db = this.db) {
    const result = await db.query(
      'SELECT * FROM project_ci_configs WHERE project_id = $1',
      [positiveId(projectId, 'projectId')]
    );
    return result.rows[0] || null;
  }

  maskedConfig(row, projectId = null) {
    if (!row) {
      return {
        projectId: projectId == null ? null : String(projectId),
        provider: JENKINS_PROVIDER,
        configured: false,
        enabled: false,
        requiredCheck: true,
        tokenConfigured: false,
        webhookConfigured: false,
        allowedJobs: [],
        defaultJob: '',
        checkName: 'jenkins',
        baseUrl: null,
        username: null,
      };
    }
    return normalizeConfigRow(row);
  }

  validateJobList(allowedJobs, defaultJob) {
    if (!Array.isArray(allowedJobs) || allowedJobs.length === 0) {
      throw new ValidationError('allowedJobs must contain at least one job');
    }
    const normalized = [];
    for (const job of allowedJobs) {
      const value = normalizedJob(job, 'allowedJobs');
      if (normalized.includes(value)) {
        throw new ValidationError('allowedJobs must not contain duplicates');
      }
      normalized.push(value);
    }
    const defaultValue = normalizedJob(defaultJob, 'defaultJob');
    if (!normalized.includes(defaultValue)) {
      throw new ValidationError('defaultJob must be in allowedJobs');
    }
    return { allowedJobs: normalized, defaultJob: defaultValue };
  }

  async getConfig(user, projectId) {
    await this.assertProjectMember(user, projectId);
    const row = await this.loadConfigRow(projectId);
    return this.maskedConfig(row, projectId);
  }

  async upsertConfig(user, projectId, input = {}) {
    const project = await this.assertProjectManager(user, projectId);
    const existing = await this.loadConfigRow(projectId);
    const { allowedJobs, defaultJob } = this.validateJobList(
      input.allowedJobs ?? existing?.allowed_jobs,
      input.defaultJob ?? existing?.default_job
    );
    const baseUrlRaw = input.baseUrl ?? existing?.base_url;
    if (!baseUrlRaw) throw new ValidationError('baseUrl is required');
    const baseUrl = await this.client.validateBaseUrl(baseUrlRaw);
    const username = String(input.username ?? existing?.username ?? '').trim();
    if (!username) throw new ValidationError('username is required');
    const apiToken = typeof input.apiToken === 'string' && input.apiToken.trim()
      ? input.apiToken.trim()
      : null;
    if (!existing && !apiToken) throw new ValidationError('apiToken is required');
    const checkName = String(input.checkName ?? existing?.check_name ?? 'jenkins').trim();
    if (!checkName || checkName.length > 100) throw new ValidationError('checkName is invalid');
    const requiredCheck = input.requiredCheck === undefined
      ? (existing?.required_check ?? true)
      : Boolean(input.requiredCheck);
    const enabled = input.enabled === undefined
      ? (existing?.enabled ?? true)
      : Boolean(input.enabled);
    const tokenEncrypted = apiToken ? encrypt(apiToken) : existing.api_token_encrypted;
    const actorId = user?.userId ?? user?.id ?? null;
    const result = await this.db.query(
      `INSERT INTO project_ci_configs
         (project_id, provider, base_url, username, api_token_encrypted,
          allowed_jobs, default_job, check_name, required_check, enabled, updated_by)
       VALUES ($1, 'jenkins', $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (project_id) DO UPDATE SET
         provider = 'jenkins',
         base_url = EXCLUDED.base_url,
         username = EXCLUDED.username,
         api_token_encrypted = EXCLUDED.api_token_encrypted,
         allowed_jobs = EXCLUDED.allowed_jobs,
         default_job = EXCLUDED.default_job,
         check_name = EXCLUDED.check_name,
         required_check = EXCLUDED.required_check,
         enabled = EXCLUDED.enabled,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()
       RETURNING *`,
      [
        project.id,
        baseUrl,
        username,
        tokenEncrypted,
        allowedJobs,
        defaultJob,
        checkName,
        requiredCheck,
        enabled,
        actorId,
      ]
    );
    const row = result.rows[0];
    await this.recordAudit({
      projectId: project.id,
      eventType: existing ? 'ci.config_updated' : 'ci.config_created',
      actorType: 'human',
      actorId,
      metadata: {
        baseUrl,
        username,
        allowedJobs,
        defaultJob,
        checkName,
        requiredCheck,
        enabled,
        tokenChanged: Boolean(apiToken),
      },
    });
    return this.maskedConfig(row, project.id);
  }

  async deleteConfig(user, projectId) {
    const project = await this.assertProjectManager(user, projectId);
    const existing = await this.loadConfigRow(projectId);
    await this.db.query('DELETE FROM project_ci_configs WHERE project_id = $1', [project.id]);
    if (existing) {
      await this.recordAudit({
        projectId: project.id,
        eventType: 'ci.config_deleted',
        actorType: 'human',
        actorId: user?.userId ?? user?.id ?? null,
        metadata: { defaultJob: existing.default_job, checkName: existing.check_name },
      });
    }
    return this.maskedConfig(null, project.id);
  }

  async testConfig(user, projectId, candidate = {}) {
    const project = await this.assertProjectManager(user, projectId);
    const existing = await this.loadConfigRow(projectId);
    const baseUrlRaw = candidate.baseUrl ?? existing?.base_url;
    const username = String(candidate.username ?? existing?.username ?? '').trim();
    const token = candidate.apiToken
      ?? (existing?.api_token_encrypted ? decrypt(existing.api_token_encrypted) : null);
    if (!baseUrlRaw || !username || !token) {
      throw new ValidationError('baseUrl, username and apiToken are required');
    }
    const baseUrl = await this.client.validateBaseUrl(baseUrlRaw);
    const defaultJob = candidate.defaultJob ?? existing?.default_job ?? null;
    const allowedJobs = candidate.allowedJobs ?? (existing?.allowed_jobs || []);
    if (defaultJob) this.validateJobList(allowedJobs, defaultJob);
    const config = { baseUrl, username, apiToken: token };
    const actorId = user?.userId ?? user?.id ?? null;
    try {
      const result = await this.client.testConnection(config, { jobPath: defaultJob });
      await this.recordAudit({
        projectId: project.id,
        eventType: 'ci.config_tested',
        actorType: 'human',
        actorId,
        metadata: { ok: true, baseUrl, defaultJob: defaultJob || null },
      });
      return result;
    } catch (error) {
      await this.recordAudit({
        projectId: project.id,
        eventType: 'ci.config_test_failed',
        actorType: 'human',
        actorId,
        metadata: {
          ok: false,
          baseUrl,
          defaultJob: defaultJob || null,
          errorCode: error.code || 'CI_UPSTREAM_FAILED',
        },
      }).catch(() => {});
      throw error;
    }
  }

  async generateWebhookSecret(user, projectId) {
    const project = await this.assertProjectManager(user, projectId);
    const existing = await this.loadConfigRow(projectId);
    if (!existing) throw new NotFoundError('CI config not found');
    const secret = crypto.randomBytes(32).toString('hex');
    const result = await this.db.query(
      `UPDATE project_ci_configs
          SET webhook_secret_encrypted = $2,
              webhook_secret_created_at = NOW(),
              updated_at = NOW()
        WHERE project_id = $1
        RETURNING *`,
      [project.id, encrypt(secret)]
    );
    await this.recordAudit({
      projectId: project.id,
      eventType: 'ci.webhook_secret_rotated',
      actorType: 'human',
      actorId: user?.userId ?? user?.id ?? null,
      metadata: { projectId: String(project.id) },
    });
    return {
      projectId: String(project.id),
      webhookConfigured: true,
      secret,
      createdAt: result.rows[0]?.webhook_secret_created_at || null,
    };
  }

  async clearWebhookSecret(user, projectId) {
    const project = await this.assertProjectManager(user, projectId);
    const existing = await this.loadConfigRow(projectId);
    if (!existing) throw new NotFoundError('CI config not found');
    await this.db.query(
      `UPDATE project_ci_configs
          SET webhook_secret_encrypted = NULL,
              webhook_secret_created_at = NULL,
              updated_at = NOW()
        WHERE project_id = $1`,
      [project.id]
    );
    await this.recordAudit({
      projectId: project.id,
      eventType: 'ci.webhook_secret_cleared',
      actorType: 'human',
      actorId: user?.userId ?? user?.id ?? null,
      metadata: { projectId: String(project.id) },
    });
    return { projectId: String(project.id), webhookConfigured: false };
  }

  async loadTicketForCi(ticketId, db = this.db) {
    const id = positiveId(ticketId, 'ticketId');
    const result = await db.query(
      `SELECT t.id, t.project_id, t.status, t.phase, t.pr_url, t.reviewed_sha,
              t.branch_name, t.assigned_runtime_id,
              p.base_branch, p.merge_checks_required,
              pr.default_branch AS repo_default_branch
         FROM tickets t
         JOIN projects p ON p.id = t.project_id
         LEFT JOIN LATERAL (
           SELECT default_branch FROM project_repos
            WHERE project_id = t.project_id AND is_active = TRUE
            ORDER BY updated_at DESC NULLS LAST, created_at DESC
            LIMIT 1
         ) pr ON TRUE
        WHERE t.id = $1 AND t.deleted_at IS NULL`,
      [id]
    );
    if (!result.rows[0]) throw new NotFoundError('Ticket not found');
    return result.rows[0];
  }

  async resolveHeadSha(ticketId, requestedSha = null, db = this.db) {
    const ticket = await this.loadTicketForCi(ticketId, db);
    const runs = await db.query(
      `SELECT head_sha FROM harness_runs
        WHERE ticket_id = $1 AND head_sha IS NOT NULL AND BTRIM(head_sha) <> ''
        ORDER BY started_at DESC, attempt DESC
        LIMIT 1`,
      [ticket.id]
    );
    const latestRunSha = runs.rows[0]?.head_sha
      ? String(runs.rows[0].head_sha).trim().toLowerCase()
      : null;
    const reviewedSha = ticket.reviewed_sha
      ? String(ticket.reviewed_sha).trim().toLowerCase()
      : null;
    const requested = requestedSha == null ? null : normalizedSha(requestedSha);
    if (requested) {
      if (requested !== latestRunSha && requested !== reviewedSha) {
        const error = new ConflictError('Requested SHA does not match the ticket head');
        error.code = 'CI_SHA_MISMATCH';
        error.details = { requestedSha: requested, ticketSha: reviewedSha || latestRunSha };
        throw error;
      }
      return { ticket, sha: requested, reviewedSha, latestRunSha };
    }
    const sha = reviewedSha || latestRunSha;
    if (!sha) throw new ValidationError('Ticket has no published head SHA');
    return { ticket, sha, reviewedSha, latestRunSha };
  }

  async recordAudit({
    projectId,
    ticketId = null,
    buildId = null,
    eventType,
    actorType = 'system',
    actorId = null,
    metadata = {},
    db = this.db,
  }) {
    await db.query(
      `INSERT INTO ci_audit_events
         (project_id, ticket_id, build_id, event_type, actor_type, actor_id, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        positiveId(projectId, 'projectId'),
        ticketId == null ? null : positiveId(ticketId, 'ticketId'),
        buildId,
        eventType,
        actorType,
        actorId == null ? null : String(actorId),
        JSON.stringify(metadata),
      ]
    );
  }

  async triggerBuildFromPublish({
    projectId,
    ticketId,
    headSha,
    prUrl = null,
    runtimeId = null,
    userId = null,
  } = {}) {
    if (!this.featureEnabled()) return null;
    const config = await this.loadConfigRow(projectId);
    if (!config || !config.enabled) return null;
    return this.triggerBuild({
      projectId: config.project_id,
      ticketId,
      requestedSha: headSha,
      job: config.default_job,
      prUrl,
      actorType: runtimeId == null ? 'system' : 'agent',
      actorId: runtimeId ?? userId,
      runtimeId,
      userId,
      auto: true,
    });
  }

  async triggerBuild({
    projectId = null,
    ticketId,
    requestedSha = null,
    job = null,
    prUrl = null,
    actorType = 'agent',
    actorId = null,
    runtimeId = null,
    userId = null,
    auto = false,
  } = {}) {
    if (!this.featureEnabled()) {
      const error = new ConflictError('CI integration is disabled');
      error.code = 'CI_DISABLED';
      throw error;
    }
    const resolved = await this.resolveHeadSha(ticketId, requestedSha);
    const ticket = resolved.ticket;
    if (projectId != null && String(projectId) !== String(ticket.project_id)) {
      throw new ForbiddenError('Ticket does not belong to the requested project');
    }
    const config = await this.loadConfigRow(ticket.project_id);
    if (!config || !config.enabled) {
      const error = new ConflictError('CI is not enabled for this project');
      error.code = 'CI_DISABLED';
      throw error;
    }
    const jobPath = normalizedJob(job || config.default_job, 'job');
    if (!Array.isArray(config.allowed_jobs) || !config.allowed_jobs.includes(jobPath)) {
      const error = new ValidationError('job is not in the project allowlist');
      error.code = 'CI_JOB_NOT_ALLOWED';
      throw error;
    }
    if (auto) {
      const priorAuto = await this.db.query(
        `SELECT * FROM ci_builds WHERE project_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [ticket.project_id, `auto:${jobPath}:${resolved.sha}`]
      );
      if (priorAuto.rows[0]) return this.formatBuild(priorAuto.rows[0]);
    }
    const active = await this.db.query(
      `SELECT * FROM ci_builds
        WHERE project_id = $1 AND job_path = $2 AND head_sha = $3
          AND status IN ('queued', 'running')
        ORDER BY created_at DESC LIMIT 1`,
      [ticket.project_id, jobPath, resolved.sha]
    );
    if (active.rows[0]) return this.formatBuild(active.rows[0]);

    const idempotencyKey = auto
      ? `auto:${jobPath}:${resolved.sha}`
      : `manual:${jobPath}:${resolved.sha}:${crypto.randomUUID()}`;
    let inserted;
    try {
      inserted = await this.db.query(
        `INSERT INTO ci_builds
           (project_id, ticket_id, job_path, check_name, head_sha, ref_name,
            idempotency_key, status, triggered_by_user_id, triggered_by_runtime_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued', $8, $9)
         RETURNING *`,
        [
          ticket.project_id,
          ticket.id,
          jobPath,
          config.check_name,
          resolved.sha,
          ticket.branch_name || null,
          idempotencyKey,
          userId == null ? null : positiveId(userId, 'userId'),
          runtimeId == null ? null : positiveId(runtimeId, 'runtimeId'),
        ]
      );
    } catch (error) {
      if (error.code === '23505') {
        const existing = await this.db.query(
          `SELECT * FROM ci_builds
            WHERE project_id = $1 AND idempotency_key = $2
            LIMIT 1`,
          [ticket.project_id, idempotencyKey]
        );
        if (existing.rows[0]) return this.formatBuild(existing.rows[0]);
        const activeAgain = await this.db.query(
          `SELECT * FROM ci_builds
            WHERE project_id = $1 AND job_path = $2 AND head_sha = $3
              AND status IN ('queued', 'running')
            ORDER BY created_at DESC LIMIT 1`,
          [ticket.project_id, jobPath, resolved.sha]
        );
        if (activeAgain.rows[0]) return this.formatBuild(activeAgain.rows[0]);
      }
      throw error;
    }
    const build = inserted.rows[0];
    const baseBranch = ticket.base_branch || ticket.repo_default_branch || 'main';
    const prUrlValue = prUrl ? String(prUrl).trim() : String(ticket.pr_url || '').trim();
    try {
      const configWithToken = {
        baseUrl: config.base_url,
        username: config.username,
        apiToken: decrypt(config.api_token_encrypted),
      };
      const trigger = await this.client.triggerBuild(configWithToken, jobPath, {
        TICKET_ID: String(ticket.id),
        GIT_SHA: resolved.sha,
        GIT_REF: ticket.branch_name || '',
        BASE_BRANCH: baseBranch,
        PR_URL: prUrlValue,
      });
      const updated = await this.db.query(
        `UPDATE ci_builds
            SET queue_id = $2, build_url = $3, updated_at = NOW()
          WHERE id = $1 AND status = 'queued'
          RETURNING *`,
        [build.id, trigger.queueId, trigger.queueUrl || null]
      );
      const row = updated.rows[0] || {
        ...build,
        queue_id: trigger.queueId,
        build_url: trigger.queueUrl || null,
      };
      await this.recordAudit({
        projectId: ticket.project_id,
        ticketId: ticket.id,
        buildId: build.id,
        eventType: 'ci.build_triggered',
        actorType,
        actorId,
        metadata: {
          jobPath,
          headSha: resolved.sha,
          queueId: trigger.queueId,
          auto,
        },
      });
      return this.formatBuild(row);
    } catch (error) {
      const message = decodeErrorText(error);
      await this.db.query(
        `UPDATE ci_builds
            SET status = 'error', error_code = $2, error_message = $3,
                finished_at = NOW(), updated_at = NOW()
          WHERE id = $1 AND status = 'queued'`,
        [build.id, error.code || 'CI_TRIGGER_FAILED', message]
      ).catch(() => {});
      await this.recordAudit({
        projectId: ticket.project_id,
        ticketId: ticket.id,
        buildId: build.id,
        eventType: 'ci.trigger_failed',
        actorType,
        actorId,
        metadata: { jobPath, headSha: resolved.sha, errorCode: error.code || 'CI_TRIGGER_FAILED' },
      }).catch(() => {});
      throw error;
    }
  }

  formatBuild(row) {
    if (!row) return null;
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      ticketId: String(row.ticket_id),
      provider: row.provider || JENKINS_PROVIDER,
      jobPath: row.job_path,
      checkName: row.check_name,
      headSha: row.head_sha,
      refName: row.ref_name || null,
      queueId: row.queue_id == null ? null : Number(row.queue_id),
      buildNumber: row.build_number == null ? null : Number(row.build_number),
      buildUrl: row.build_url || null,
      status: row.status,
      errorCode: row.error_code || null,
      errorMessage: row.error_message || null,
      createdAt: row.created_at || null,
      updatedAt: row.updated_at || null,
      startedAt: row.started_at || null,
      finishedAt: row.finished_at || null,
    };
  }

  async listBuilds(user, ticketId, { limit = 20, offset = 0 } = {}) {
    const ticket = await this.loadTicketForCi(ticketId);
    if (user && !user.__runtimeActor) {
      await this.assertProjectMember(user, ticket.project_id);
    }
    const config = await this.loadConfigRow(ticket.project_id);
    const result = await this.db.query(
      `SELECT * FROM ci_builds
        WHERE ticket_id = $1
        ORDER BY created_at DESC
        LIMIT $2 OFFSET $3`,
      [ticket.id, limit, offset]
    );
    return {
      configured: Boolean(config),
      enabled: Boolean(config && config.enabled),
      builds: result.rows.map(row => this.formatBuild(row)),
      limit,
      offset,
    };
  }

  async getBuild(user, ticketId, buildId) {
    const ticket = await this.loadTicketForCi(ticketId);
    if (user && !user.__runtimeActor) {
      await this.assertProjectMember(user, ticket.project_id);
    }
    const result = await this.db.query(
      `SELECT * FROM ci_builds WHERE id = $1 AND ticket_id = $2`,
      [buildId, ticket.id]
    );
    if (!result.rows[0]) throw new NotFoundError('CI build not found');
    return this.formatBuild(result.rows[0]);
  }

  async getLogs(user, ticketId, buildId, { offset = 0, limit = 32768 } = {}) {
    const ticket = await this.loadTicketForCi(ticketId);
    if (user && !user.__runtimeActor) {
      await this.assertProjectMember(user, ticket.project_id);
    }
    const buildResult = await this.db.query(
      `SELECT * FROM ci_builds WHERE id = $1 AND ticket_id = $2`,
      [buildId, ticket.id]
    );
    const build = buildResult.rows[0];
    if (!build) throw new NotFoundError('CI build not found');
    if (build.build_number == null) {
      throw new ConflictError('CI build has not started yet');
    }
    const config = await this.loadConfigRow(ticket.project_id);
    if (!config) throw new NotFoundError('CI config not found');
    const token = decrypt(config.api_token_encrypted);
    const rawText = await this.client.getConsoleText(
      { baseUrl: config.base_url, username: config.username, apiToken: token },
      build.job_path,
      build.build_number
    );
    let redacted = redactText(rawText);
    if (token) redacted = redacted.split(token).join('[REDACTED]');
    if (config.webhook_secret_encrypted) {
      try {
        const webhookSecret = decrypt(config.webhook_secret_encrypted);
        if (webhookSecret) redacted = redacted.split(webhookSecret).join('[REDACTED]');
      } catch {
        // A malformed stored webhook secret is irrelevant to Jenkins logs.
      }
    }
    const start = Math.max(0, Math.min(Number(offset) || 0, redacted.length));
    const size = Math.max(1, Math.min(Number(limit) || 32768, 65536));
    const text = redacted.slice(start, start + size);
    const nextOffset = start + text.length;
    const truncated = nextOffset < redacted.length;
    const actor = user || {};
    await this.recordAudit({
      projectId: ticket.project_id,
      ticketId: ticket.id,
      buildId: build.id,
      eventType: 'ci.log_read',
      actorType: actor.__runtimeActor ? 'agent' : 'human',
      actorId: actor.__runtimeActor ? actor.__runtimeActor : (actor.userId ?? actor.id ?? null),
      metadata: { offset: start, limit: size, returned: text.length, truncated },
    });
    return { text, nextOffset, truncated };
  }

  async getCheckEvidence(projectId, ticketId, {
    headSha = null,
    requiredChecks = null,
  } = {}) {
    if (!this.featureEnabled()) return null;
    const id = positiveId(projectId, 'projectId');
    const config = await this.loadConfigRow(id);
    if (!config || !config.enabled) return null;
    let requiredNames = requiredChecks;
    if (!Array.isArray(requiredNames)) {
      const projectResult = await this.db.query(
        'SELECT merge_checks_required FROM projects WHERE id = $1',
        [id]
      );
      requiredNames = parseRequiredChecks(projectResult.rows[0]?.merge_checks_required);
    }
    const namedRequired = requiredNames.includes(config.check_name);
    const required = Boolean(config.required_check) || namedRequired;
    const sha = headSha ? normalizedSha(headSha, 'headSha') : null;
    let build = null;
    if (sha) {
      const builds = await this.db.query(
        `SELECT * FROM ci_builds
          WHERE project_id = $1 AND ticket_id = $2 AND job_path = $3 AND head_sha = $4
          ORDER BY created_at DESC
          LIMIT 1`,
        [id, positiveId(ticketId, 'ticketId'), config.default_job, sha]
      );
      build = builds.rows[0] || null;
    }
    return {
      configured: true,
      enabled: true,
      checkName: config.check_name,
      requiredCheck: Boolean(config.required_check),
      required,
      namedRequired,
      check: buildCheck(build, config.check_name),
    };
  }

  async mergeCheckResult(projectId, ticketId, {
    headSha,
    requiredChecks = null,
    required = true,
  } = {}) {
    const evidence = await this.getCheckEvidence(projectId, ticketId, {
      headSha,
      requiredChecks,
    });
    if (!evidence) return null;
    if (!required) return { ...evidence, check: buildCheck(null, evidence.checkName) };
    return evidence;
  }

  async reconcileBuild(buildId, { force = false } = {}) {
    const id = String(buildId);
    const buildResult = await this.db.query(
      `SELECT * FROM ci_builds WHERE id = $1`,
      [id]
    );
    const build = buildResult.rows[0];
    if (!build) throw new NotFoundError('CI build not found');
    if (!['queued', 'running'].includes(build.status)) return this.formatBuild(build);
    const config = await this.loadConfigRow(build.project_id);
    if (!config) {
      await this.markBuildError(build, 'CI_CONFIG_MISSING', 'CI config no longer exists');
      return this.formatBuild({ ...build, status: 'error', error_code: 'CI_CONFIG_MISSING' });
    }
    const configWithToken = {
      baseUrl: config.base_url,
      username: config.username,
      apiToken: decrypt(config.api_token_encrypted),
    };
    try {
      if (build.status === 'queued') {
        if (build.queue_id == null) {
          const ageMs = Date.now() - new Date(build.created_at).getTime();
          if (ageMs > queueTimeoutMs()) {
            await this.markBuildError(build, 'CI_QUEUE_TIMEOUT', 'Jenkins trigger never returned a queue id');
            return this.formatBuild({ ...build, status: 'error', error_code: 'CI_QUEUE_TIMEOUT' });
          }
          await this.touchPolled(build.id);
          return this.formatBuild(build);
        }
        const queue = await this.client.getQueueItem(configWithToken, build.queue_id);
        if (queue.status === 'aborted' || queue.cancelled) {
          const updated = await this.updateBuildTerminal(build, 'aborted', {
            errorCode: 'CI_QUEUE_CANCELLED',
            errorMessage: 'Jenkins queue item was cancelled',
          });
          return this.formatBuild(updated || { ...build, status: 'aborted' });
        }
        if (queue.status === 'running' && queue.buildNumber) {
          const updated = await this.db.query(
            `UPDATE ci_builds
                SET status = 'running', build_number = $2, build_url = COALESCE($3, build_url),
                    started_at = COALESCE(started_at, NOW()), last_polled_at = NOW(), updated_at = NOW()
              WHERE id = $1 AND status IN ('queued', 'running')
              RETURNING *`,
            [build.id, queue.buildNumber, queue.buildUrl || null]
          );
          await this.recordAudit({
            projectId: build.project_id,
            ticketId: build.ticket_id,
            buildId: build.id,
            eventType: 'ci.build_started',
            actorType: 'system',
            metadata: { buildNumber: queue.buildNumber },
          });
          return this.formatBuild(updated.rows[0] || { ...build, status: 'running', build_number: queue.buildNumber });
        }
        const ageMs = Date.now() - new Date(build.created_at).getTime();
        if (ageMs > queueTimeoutMs()) {
          await this.markBuildError(build, 'CI_QUEUE_TIMEOUT', 'Jenkins queue item did not start');
          return this.formatBuild({ ...build, status: 'error', error_code: 'CI_QUEUE_TIMEOUT' });
        }
        await this.touchPolled(build.id);
        return this.formatBuild(build);
      }

      if (build.build_number == null) {
        await this.markBuildError(build, 'CI_BUILD_MISSING', 'Running build has no number');
        return this.formatBuild({ ...build, status: 'error', error_code: 'CI_BUILD_MISSING' });
      }
      if (elapsedMs(build, 'started_at') > buildTimeoutMs()
          || elapsedMs(build, 'created_at') > buildTimeoutMs() * 2) {
        await this.markBuildError(build, 'CI_BUILD_TIMEOUT', 'Jenkins build exceeded the configured timeout');
        return this.formatBuild({ ...build, status: 'error', error_code: 'CI_BUILD_TIMEOUT' });
      }
      const result = await this.client.getBuild(configWithToken, build.job_path, build.build_number);
      if (['queued', 'running'].includes(result.status)) {
        if (elapsedMs(build, 'started_at') > buildTimeoutMs()
            || elapsedMs(build, 'created_at') > buildTimeoutMs() * 2) {
          await this.markBuildError(build, 'CI_BUILD_TIMEOUT', 'Jenkins build exceeded the configured timeout');
          return this.formatBuild({ ...build, status: 'error', error_code: 'CI_BUILD_TIMEOUT' });
        }
        await this.touchPolled(build.id);
        return this.formatBuild({ ...build, status: 'running', build_number: build.build_number });
      }
      const updated = await this.updateBuildTerminal(build, result.status, {
        buildUrl: result.buildUrl || null,
        startedAt: result.startedAt,
      });
      return this.formatBuild(updated || { ...build, status: result.status });
    } catch (error) {
      if (force && error.code === 'CI_JOB_NOT_FOUND') {
        await this.markBuildError(build, error.code, error.message);
        return this.formatBuild({ ...build, status: 'error', error_code: error.code });
      }
      if (build.status === 'queued' && elapsedMs(build, 'created_at') > queueTimeoutMs()) {
        await this.markBuildError(build, 'CI_QUEUE_TIMEOUT', 'Jenkins queue item timed out during reconciliation');
        return this.formatBuild({ ...build, status: 'error', error_code: 'CI_QUEUE_TIMEOUT' });
      }
      if (build.status === 'running'
          && (elapsedMs(build, 'started_at') > buildTimeoutMs()
            || elapsedMs(build, 'created_at') > buildTimeoutMs() * 2)) {
        await this.markBuildError(build, 'CI_BUILD_TIMEOUT', 'Jenkins build timed out during reconciliation');
        return this.formatBuild({ ...build, status: 'error', error_code: 'CI_BUILD_TIMEOUT' });
      }
      await this.touchPolled(build.id).catch(() => {});
      throw error;
    }
  }

  async touchPolled(buildId) {
    await this.db.query(
      'UPDATE ci_builds SET last_polled_at = NOW(), updated_at = NOW() WHERE id = $1',
      [buildId]
    );
  }

  async markBuildError(build, code, message) {
    const result = await this.db.query(
      `UPDATE ci_builds
          SET status = 'error', error_code = $2, error_message = $3,
              finished_at = NOW(), last_polled_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND status IN ('queued', 'running')
        RETURNING *`,
      [build.id, code, redactText(message || '').slice(0, 1000)]
    );
    if (result.rows[0]) {
      await this.recordAudit({
        projectId: build.project_id,
        ticketId: build.ticket_id,
        buildId: build.id,
        eventType: 'ci.build_failed',
        actorType: 'system',
        metadata: { errorCode: code },
      }).catch(() => {});
    }
    return result.rows[0] || null;
  }

  async updateBuildTerminal(build, status, {
    errorCode = null,
    errorMessage = null,
    buildUrl = null,
    startedAt = null,
  } = {}) {
    const result = await this.db.query(
      `UPDATE ci_builds
          SET status = $2,
              error_code = COALESCE($3, error_code),
              error_message = COALESCE($4, error_message),
              build_url = COALESCE($5, build_url),
              started_at = COALESCE(started_at, $6, NOW()),
              finished_at = NOW(),
              last_polled_at = NOW(),
              updated_at = NOW()
        WHERE id = $1 AND status IN ('queued', 'running')
        RETURNING *`,
      [
        build.id,
        status,
        errorCode,
        errorMessage == null ? null : redactText(String(errorMessage)).slice(0, 1000),
        buildUrl,
        startedAt || null,
      ]
    );
    const updated = result.rows[0];
    if (updated) {
      await this.recordAudit({
        projectId: build.project_id,
        ticketId: build.ticket_id,
        buildId: build.id,
        eventType: 'ci.build_completed',
        actorType: 'system',
        metadata: { status, errorCode: errorCode || null },
      }).catch(() => {});
    }
    return updated;
  }

  async receiveWebhook(projectId, headers = {}, rawBody = null) {
    const id = positiveId(projectId, 'projectId');
    await this.requireProject(id);
    const config = await this.loadConfigRow(id);
    if (!config || !config.webhook_secret_encrypted) {
      throw new NotFoundError('CI webhook is not configured for this project');
    }
    const body = Buffer.isBuffer(rawBody)
      ? rawBody
      : Buffer.from(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody || {}));
    const signatureHeader = headerValue(headers, 'x-vibecode-signature');
    if (!signatureHeader) throw new UnauthorizedError('Missing webhook signature');
    const secret = decrypt(config.webhook_secret_encrypted);
    if (!verifySignature(body, signatureHeader, secret)) {
      throw new UnauthorizedError('Invalid webhook signature');
    }
    const deliveryId = headerValue(headers, 'x-vibecode-delivery');
    if (!deliveryId || deliveryId.length > 200) {
      throw new ValidationError('X-Vibecode-Delivery header is required');
    }
    let payload;
    try {
      payload = JSON.parse(body.toString('utf8'));
    } catch {
      throw new ValidationError('Invalid JSON webhook payload');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new ValidationError('Webhook payload must be a JSON object');
    }
    const validated = ciWebhookPayloadSchema.validate(payload, {
      abortEarly: false,
      allowUnknown: false,
      convert: true,
    });
    if (validated.error) {
      throw new ValidationError('Invalid Jenkins webhook payload', validated.error.details.map(
        detail => ({
          field: detail.path.join('.'),
          type: detail.type,
        })
      ));
    }
    payload = validated.value;
    const payloadHash = crypto.createHash('sha256').update(body).digest('hex');
    let delivery;
    try {
      const inserted = await this.db.query(
        `INSERT INTO ci_webhook_deliveries
           (project_id, delivery_id, job_path, build_number, head_sha, payload_sha256)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [
          id,
          deliveryId,
          payload.jobPath || payload.job_path || null,
          payload.buildNumber ?? payload.build_number ?? null,
          payload.headSha || payload.head_sha || null,
          payloadHash,
        ]
      );
      delivery = inserted.rows[0];
    } catch (error) {
      if (error.code === '23505') {
        const existing = await this.db.query(
          `SELECT * FROM ci_webhook_deliveries
            WHERE project_id = $1 AND delivery_id = $2`,
          [id, deliveryId]
        );
        return {
          accepted: true,
          duplicate: true,
          outcome: existing.rows[0]?.outcome || 'ignored',
        };
      }
      throw error;
    }
    const buildMatch = await this.findWebhookBuild(id, payload);
    if (!buildMatch) {
      await this.finishWebhookDelivery(delivery.id, 'unmatched', { errorCode: 'CI_BUILD_NOT_FOUND' });
      await this.recordAudit({
        projectId: id,
        eventType: 'ci.webhook_unmatched',
        actorType: 'system',
        metadata: {
          deliveryId,
          jobPath: payload.jobPath || payload.job_path || null,
          buildNumber: payload.buildNumber ?? payload.build_number ?? null,
        },
      }).catch(() => {});
      return { accepted: true, outcome: 'unmatched' };
    }
    const build = buildMatch;
    const state = webhookState(payload);
    await this.db.query(
      `UPDATE ci_webhook_deliveries
          SET build_id = $2, ticket_id = $3, job_path = COALESCE($4, job_path),
              build_number = COALESCE($5, build_number), head_sha = COALESCE($6, head_sha),
              processed_at = NOW(), outcome = 'applied'
        WHERE id = $1`,
      [delivery.id, build.id, build.ticket_id, build.job_path, build.build_number, build.head_sha]
    );
    if (['queued', 'running'].includes(build.status) && state.status === 'running') {
      await this.db.query(
        `UPDATE ci_builds
            SET status = 'running', started_at = COALESCE(started_at, NOW()),
                last_polled_at = NOW(), updated_at = NOW()
          WHERE id = $1 AND status IN ('queued', 'running')`,
        [build.id]
      );
      await this.recordAudit({
        projectId: id,
        ticketId: build.ticket_id,
        buildId: build.id,
        eventType: 'ci.webhook_applied',
        actorType: 'system',
        metadata: { deliveryId, state: state.status },
      }).catch(() => {});
      return { accepted: true, outcome: 'applied' };
    }
    if (['queued', 'running'].includes(build.status) && ['success', 'failure', 'unstable', 'aborted', 'error'].includes(state.status)) {
      await this.updateBuildTerminal(build, state.status, {
        errorCode: state.errorCode || null,
        errorMessage: state.errorMessage || null,
      });
      await this.recordAudit({
        projectId: id,
        ticketId: build.ticket_id,
        buildId: build.id,
        eventType: 'ci.webhook_applied',
        actorType: 'system',
        metadata: { deliveryId, state: state.status },
      }).catch(() => {});
      return { accepted: true, outcome: 'applied' };
    }
    await this.finishWebhookDelivery(delivery.id, 'ignored', { errorCode: 'CI_WEBHOOK_STALE' });
    await this.recordAudit({
      projectId: id,
      ticketId: build.ticket_id,
      buildId: build.id,
      eventType: 'ci.webhook_ignored',
      actorType: 'system',
      metadata: { deliveryId, currentStatus: build.status, incomingStatus: state.status },
    }).catch(() => {});
    return { accepted: true, outcome: 'ignored' };
  }

  async finishWebhookDelivery(id, outcome, { errorCode = null } = {}) {
    await this.db.query(
      `UPDATE ci_webhook_deliveries
          SET outcome = $2, error_code = $3, processed_at = NOW()
        WHERE id = $1`,
      [id, outcome, errorCode]
    );
  }

  async findWebhookBuild(projectId, payload) {
    const jobPath = payload.jobPath || payload.job_path || null;
    const buildNumber = payload.buildNumber ?? payload.build_number ?? null;
    const queueId = payload.queueId ?? payload.queue_id ?? null;
    const headSha = payload.headSha || payload.head_sha || null;
    const clauses = ['project_id = $1'];
    const params = [projectId];
    if (queueId != null) {
      params.push(Number(queueId));
      clauses.push(`queue_id = $${params.length}`);
    } else if (jobPath && buildNumber != null) {
      params.push(jobPath, Number(buildNumber));
      clauses.push(`job_path = $${params.length - 1} AND build_number = $${params.length}`);
    } else if (headSha) {
      params.push(String(headSha).toLowerCase());
      clauses.push(`head_sha = $${params.length}`);
    } else {
      return null;
    }
    const result = await this.db.query(
      `SELECT * FROM ci_builds WHERE ${clauses.join(' AND ')}
        ORDER BY created_at DESC LIMIT 1`,
      params
    );
    return result.rows[0] || null;
  }
}

function decodeErrorText(error) {
  return redactText(String(error && error.message ? error.message : error || '')).slice(0, 1000);
}

function headerValue(headers, name) {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers || {})) {
    if (key.toLowerCase() !== target) continue;
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === 'string' && first.trim()) return first.trim();
  }
  return null;
}

function verifySignature(body, header, secret) {
  const provided = String(header || '').trim().replace(/^sha256=/i, '');
  if (!/^[0-9a-f]{64}$/i.test(provided)) return false;
  const expected = crypto.createHmac('sha256', secret).update(body).digest('hex');
  const a = Buffer.from(provided.toLowerCase(), 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function webhookState(payload) {
  const supplied = payload.status == null ? null : String(payload.status).trim().toLowerCase();
  if (supplied && STATUSES.includes(supplied)) {
    if (supplied === 'error') {
      return {
        status: 'error',
        errorCode: payload.errorCode || payload.error_code || 'CI_BUILD_ERROR',
        errorMessage: payload.errorMessage || payload.error_message || null,
      };
    }
    return { status: supplied };
  }
  if (payload.building === true) return { status: 'running' };
  const result = payload.result == null ? null : String(payload.result).trim().toUpperCase();
  if (!result && payload.building === false) return { status: 'running' };
  switch (result) {
    case 'SUCCESS': return { status: 'success' };
    case 'FAILURE': return { status: 'failure' };
    case 'UNSTABLE': return { status: 'unstable' };
    case 'ABORTED':
    case 'NOT_BUILT': return { status: 'aborted' };
    default: return { status: 'running' };
  }
}


function buildTimeoutMs() {
  const value = Number(process.env.CI_BUILD_TIMEOUT_SECONDS);
  const seconds = Number.isInteger(value) && value >= 60 && value <= 604800 ? value : 3600;
  return seconds * 1000;
}

function elapsedMs(build, field) {
  const stamp = build && build[field] ? new Date(build[field]).getTime() : NaN;
  if (!Number.isFinite(stamp)) return 0;
  return Math.max(0, Date.now() - stamp);
}

function queueTimeoutMs() {
  const value = Number(process.env.CI_QUEUE_TIMEOUT_SECONDS);
  const seconds = Number.isInteger(value) && value >= 10 && value <= 86400 ? value : 300;
  return seconds * 1000;
}

module.exports = new CiIntegrationService();
module.exports.CiIntegrationService = CiIntegrationService;
module.exports.featureEnabled = featureEnabled;
module.exports.parseRequiredChecks = parseRequiredChecks;
module.exports.NormalizedConfig = normalizeConfigRow;
module.exports.STATUSES = STATUSES;
module.exports.checkState = checkState;
module.exports.buildCheck = buildCheck;
module.exports.verifySignature = verifySignature;
module.exports.webhookState = webhookState;
