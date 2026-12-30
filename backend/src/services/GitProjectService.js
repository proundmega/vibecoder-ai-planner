const crypto = require('crypto');
const Project = require('../models/project');
const Ticket = require('../models/ticket');
const User = require('../models/user');
const path = require('path');
const { pool } = require('../db');
const PermissionService = require('./PermissionService');
const GitHubAppAuthService = require('./GitHubAppAuthService');
const { encrypt, decrypt } = require('../utils/crypto');
const { NotFoundError, ForbiddenError, ValidationError } = require('../errors/HttpError');
const logger = require('../utils/logger');
const gitProviders = require('../providers/git');
const BaseBranchResolver = require('./BaseBranchResolver');
const { webhookSecretGraceSeconds } = require('../utils/webhookSecretGrace');
const webhookSecretMetrics = require('./GitWebhookSecretMetrics');

const DEFAULT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS = 24 * 60 * 60;
const MIN_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS = 60;
const MAX_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS = 7 * 24 * 60 * 60;
const WEBHOOK_SECRET_CLEANUP_INTERVAL_MS = DEFAULT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS * 1000;
// fg-117 (fg-78 D2): bound each cleanup pass so a future generation model
// cannot hold one unbounded UPDATE over the whole table.
const DEFAULT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE = 1000;
const MAX_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE = 1000;
const DEFAULT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES = 20;
const MAX_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES = 20;

const CLEANUP_EXPIRED_WEBHOOK_SECRETS_SQL = `
  UPDATE project_repos
     SET webhook_previous_secret_encrypted = NULL,
         webhook_previous_secret_expires_at = NULL,
         updated_at = NOW()
   WHERE id IN (
     SELECT id
       FROM project_repos
      WHERE webhook_previous_secret_expires_at IS NOT NULL
        AND webhook_previous_secret_expires_at <= $1
      ORDER BY webhook_previous_secret_expires_at, id
      LIMIT $2
   )
  RETURNING id
`;

function clampInt(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

function boundedEnvInt(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(String(raw).trim());
  if (!Number.isFinite(parsed)) return fallback;
  return clampInt(parsed, fallback, min, max);
}

/** fg-105 (fg-78 D1): operator-tunable cleanup cadence, daily by default. */
function webhookSecretCleanupIntervalMs() {
  const raw = process.env.GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return WEBHOOK_SECRET_CLEANUP_INTERVAL_MS;
  }
  const parsed = Number(String(raw).trim());
  if (!Number.isFinite(parsed)) return WEBHOOK_SECRET_CLEANUP_INTERVAL_MS;
  const seconds = Math.min(
    MAX_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS,
    Math.max(MIN_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS, Math.floor(parsed))
  );
  return seconds * 1000;
}

/** fg-117 (fg-78 D2): rows per bounded cleanup batch. */
function webhookSecretCleanupBatchSize() {
  return boundedEnvInt(
    'GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE',
    DEFAULT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE,
    1,
    MAX_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE
  );
}

/** fg-117 (fg-78 D2): bounded batches per cleanup pass. */
function webhookSecretCleanupMaxBatches() {
  return boundedEnvInt(
    'GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES',
    DEFAULT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES,
    1,
    MAX_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES
  );
}

function decryptable(value) {
  if (!value) return false;
  try {
    decrypt(value);
    return true;
  } catch {
    return false;
  }
}

function activePreviousSecretExpiry(
  value,
  previousUsable,
  currentUsable,
  now = Date.now()
) {
  // Match the receiver: grace 0 is a kill switch, and both the current and the
  // previous ciphertext must be usable before an old secret can be accepted.
  if (!value || previousUsable !== true || currentUsable !== true) return null;
  if (webhookSecretGraceSeconds() <= 0) return null;
  const at = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(at) && at > now ? value : null;
}

/**
 * Provider-neutral repository connection and publish service.
 *
 * `GitHubService` remains the compatibility facade for the existing `/github`
 * routes; this service owns validation, credential storage and provider
 * operations for every registered Git provider.
 */
class GitProjectService {
  async connect(projectId, input = {}, userId) {
    const project = await Project.findById(projectId);
    if (!project) throw new NotFoundError('Project not found');

    const user = await User.find(userId);
    const isAdmin = await PermissionService.hasPermission(
      user?.role || 'user', 'PROJECT_MANAGE_MEMBERS');
    if (!isAdmin && String(project.ownerId) !== String(userId)) {
      throw new ForbiddenError('Only project owner or admin can connect a repository');
    }

    const providerId = gitProviders.normalizeProviderId(input.provider || 'github');
    const capabilities = gitProviders.getCapabilities(providerId);
    const globalGithubMode = providerId === 'github'
      ? GitHubAppAuthService.getAuthMode()
      : null;
    if (providerId === 'github' && input.authMode && input.authMode !== globalGithubMode) {
      throw new ValidationError(
        `GitHub auth mode is deployment-wide (${globalGithubMode}); `
        + `explicit ${input.authMode} is not supported`
      );
    }
    const localFilesystem = providerId === 'local'
      && typeof input.repoUrl === 'string'
      && (/^file:\/\//i.test(input.repoUrl.trim())
        || path.isAbsolute(input.repoUrl.trim()));
    const authMode = input.authMode
      || (providerId === 'github'
        ? globalGithubMode
        : providerId === 'local'
          ? (localFilesystem ? 'none' : 'ssh')
          : 'pat');
    if (!capabilities.authModes.includes(authMode)) {
      throw new ValidationError(`Unsupported auth mode for ${providerId}: ${authMode}`);
    }

    const token = typeof input.token === 'string' && input.token.trim()
      ? input.token.trim()
      : null;
    const sshKey = typeof input.sshKey === 'string' && input.sshKey.trim()
      ? input.sshKey.trim()
      : null;
    if (['pat', 'project_token'].includes(authMode) && !token) {
      throw new ValidationError(`A token is required for ${authMode} authentication`);
    }
    if (authMode === 'ssh' && !sshKey) {
      throw new ValidationError('An SSH key is required for ssh authentication');
    }
    if (capabilities.requiresBaseUrl && !input.baseUrl) {
      throw new ValidationError(`baseUrl is required for ${providerId}`);
    }

    const baseUrl = input.baseUrl ? await gitProviders.assertSafeBaseUrl(input.baseUrl) : null;
    const providerConfig = {
      credential: token || sshKey,
      baseUrl,
      authMode,
    };
    if (input.providerProjectId !== undefined && input.providerProjectId !== null
        && String(input.providerProjectId).trim()) {
      providerConfig.projectId = input.providerProjectId;
    }
    const provider = gitProviders.registry.get(providerId, providerConfig);
    let parsedRepo;
    try {
      parsedRepo = provider.parseRepoUrl(input.repoUrl);
    } catch (error) {
      throw new ValidationError(error.message);
    }
    // Self-hosted providers expand an `owner/repo` shorthand into a clone URL;
    // store that canonical form so the agent receives a usable remote.
    // Self-hosted providers store their canonical clone URL; local paths are
    // canonicalized to file:// so the agent and backend agree on the root.
    const repoUrl = parsedRepo.cloneUrl
      && (capabilities.requiresBaseUrl || providerId === 'local')
      ? parsedRepo.cloneUrl
      : input.repoUrl;
    const validation = await provider.validateRepoAccess(repoUrl, token || sshKey);
    if (!validation.accessible) {
      throw new ValidationError(`Cannot access repository: ${validation.error}`);
    }

    const result = await pool.query(
      `INSERT INTO project_repos
         (project_id, provider, repo_url, access_token_encrypted, default_branch, is_active,
          provider_base_url, provider_project_id, auth_mode, ssh_key_encrypted)
       VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7, $8, $9)
       ON CONFLICT (project_id, provider) DO UPDATE
       SET repo_url = EXCLUDED.repo_url,
           access_token_encrypted = EXCLUDED.access_token_encrypted,
           default_branch = EXCLUDED.default_branch,
           provider_base_url = EXCLUDED.provider_base_url,
           provider_project_id = EXCLUDED.provider_project_id,
           auth_mode = EXCLUDED.auth_mode,
           ssh_key_encrypted = EXCLUDED.ssh_key_encrypted,
           is_active = TRUE,
           updated_at = NOW()
       RETURNING *`,
      [
        projectId,
        providerId,
        repoUrl,
        token ? encrypt(token) : null,
        input.defaultBranch || validation.defaultBranch || 'main',
        baseUrl,
        input.providerProjectId || null,
        authMode,
        sshKey ? encrypt(sshKey) : null,
      ]
    );

    return this._formatRepoResult(result.rows[0]);
  }

  async disconnect(projectId, { provider = null } = {}) {
    const project = await Project.findById(projectId);
    if (!project) throw new NotFoundError('Project not found');

    if (provider) {
      await pool.query(
        `UPDATE project_repos
         SET is_active = FALSE, updated_at = NOW()
         WHERE project_id = $1 AND provider = $2`,
        [projectId, provider]
      );
    } else {
      await pool.query(
        'UPDATE project_repos SET is_active = FALSE, updated_at = NOW() WHERE project_id = $1',
        [projectId]
      );
    }

    return { success: true };
  }

  async getRepo(projectId, { provider = null } = {}) {
    const project = await Project.findById(projectId);
    if (!project) throw new NotFoundError('Project not found');

    const row = await this._getRepoRow(projectId, { provider });
    return row ? this._formatRepoResult(row) : null;
  }

  /**
   * Return the credential an agent needs for the active repository. GitHub App
   * mode deliberately returns no stored PAT: the agent requests a scoped token
   * from the existing token route instead.
   */
  async getAgentCredential(projectId, { provider = null } = {}) {
    const row = await this._getRepoRow(projectId, { provider });
    if (!row) return null;

    const { branch: baseBranch } = await BaseBranchResolver.resolve(projectId, {
      repo: row,
    });
    const providerId = row.provider || 'github';
    if (providerId === 'github') {
      const mode = GitHubAppAuthService.getAuthMode();
      if (mode === 'app') {
        return {
          repoUrl: row.repo_url,
          accessToken: null,
          authMode: 'app',
          baseBranch,
        };
      }
      if (!GitHubAppAuthService.isPatAllowed()) {
        throw new ForbiddenError(
          'PAT fallback is disabled; configure a GitHub App or set ALLOW_PAT=true for local development'
        );
      }
      await GitHubAppAuthService.assertProjectEnabled(projectId);
      return {
        repoUrl: row.repo_url,
        accessToken: row.access_token_encrypted ? decrypt(row.access_token_encrypted) : null,
        authMode: 'pat',
        baseBranch,
      };
    }

    const authMode = row.auth_mode || 'pat';
    return {
      provider: providerId,
      repoUrl: row.repo_url,
      providerBaseUrl: row.provider_base_url || null,
      providerProjectId: row.provider_project_id || null,
      accessToken: authMode === 'ssh'
        ? null
        : (row.access_token_encrypted ? decrypt(row.access_token_encrypted) : null),
      sshKey: authMode === 'ssh' && row.ssh_key_encrypted
        ? decrypt(row.ssh_key_encrypted)
        : null,
      authMode,
      baseBranch,
    };
  }

  async getRepos(projectId, { provider = null } = {}) {
    const result = provider
      ? await pool.query(
        `SELECT * FROM project_repos
         WHERE project_id = $1 AND provider = $2 AND is_active = TRUE
         ORDER BY created_at DESC`,
        [projectId, provider]
      )
      : await pool.query(
        `SELECT * FROM project_repos
         WHERE project_id = $1 AND is_active = TRUE
         ORDER BY created_at DESC`,
        [projectId]
      );

    return result.rows.map(row => this._formatRepoResult(row));
  }

  /**
   * fg-63: generate and store one webhook secret for an explicit provider.
   * The plaintext is returned once; the row keeps only the ciphertext.
   */
  async rotateWebhookSecret(projectId, provider, { baseUrl = null } = {}) {
    const providerId = this._webhookProvider(provider);
    const project = await Project.findById(projectId);
    if (!project) throw new NotFoundError('Project not found');

    const secret = crypto.randomBytes(32).toString('hex');
    const graceSeconds = webhookSecretGraceSeconds();
    const expiresAt = graceSeconds > 0
      ? new Date(Date.now() + graceSeconds * 1000)
      : null;
    const result = await pool.query(
      `UPDATE project_repos
          SET webhook_previous_secret_encrypted = CASE
                WHEN $4::int > 0 AND webhook_secret_encrypted IS NOT NULL
                  THEN webhook_secret_encrypted
                ELSE NULL
              END,
              webhook_previous_secret_expires_at = CASE
                WHEN $4::int > 0 AND webhook_secret_encrypted IS NOT NULL
                  THEN $5::timestamptz
                ELSE NULL
              END,
              webhook_secret_encrypted = $3,
              webhook_secret_created_at = NOW(),
              updated_at = NOW()
        WHERE project_id = $1 AND provider = $2 AND is_active = TRUE
        RETURNING id, provider, webhook_secret_created_at,
                  webhook_secret_encrypted,
                  webhook_previous_secret_encrypted,
                  webhook_previous_secret_expires_at`,
      [projectId, providerId, encrypt(secret), graceSeconds, expiresAt]
    );
    const row = result.rows[0];
    if (!row) {
      throw new NotFoundError(`No active ${providerId} repository connected to this project`);
    }

    // A rotation copies the old secret into `previous`; if that value cannot be
    // decrypted there is nothing to preserve, so clear it instead of keeping a
    // warning the operator cannot act on. Match the ciphertext we read so a
    // concurrent rotation's fresh grace value is never cleared, and treat the
    // cleanup as best-effort: the rotation has already committed and its
    // one-time secret must still reach the operator even if this write fails.
    if (row.webhook_previous_secret_encrypted
        && !decryptable(row.webhook_previous_secret_encrypted)) {
      const unusablePrevious = row.webhook_previous_secret_encrypted;
      try {
        const cleared = await pool.query(
          `UPDATE project_repos
              SET webhook_previous_secret_encrypted = NULL,
                  webhook_previous_secret_expires_at = NULL,
                  updated_at = NOW()
            WHERE id = $1 AND webhook_previous_secret_encrypted = $2`,
          [row.id, unusablePrevious]
        );
        if (cleared.rowCount > 0) {
          row.webhook_previous_secret_encrypted = null;
          row.webhook_previous_secret_expires_at = null;
        }
      } catch (error) {
        logger.warn(
          `Could not clear an undecryptable previous webhook secret for project ${projectId} (${providerId}): ${error.message}`
        );
      }
    }

    const currentSecretUsable = row.webhook_secret_encrypted
      ? decryptable(row.webhook_secret_encrypted)
      : null;
    const previousSecretUsable = row.webhook_previous_secret_encrypted
      ? decryptable(row.webhook_previous_secret_encrypted)
      : null;
    return {
      provider: providerId,
      secret,
      webhookUrl: this._webhookUrl(providerId, projectId, baseUrl),
      createdAt: row.webhook_secret_created_at,
      currentSecretUsable,
      previousSecretUsable,
      previousSecretExpiresAt: activePreviousSecretExpiry(
        row.webhook_previous_secret_expires_at,
        previousSecretUsable,
        currentSecretUsable
      ),
    };
  }

  /**
   * fg-63: report whether a provider row has a webhook secret. The secret is
   * never returned; only the configured flag, URL, creation time and active
   * previous-secret expiry.
   */
  async getWebhookInfo(projectId, provider, { baseUrl = null } = {}) {
    const providerId = this._webhookProvider(provider);
    const result = await pool.query(
      `SELECT provider, webhook_secret_encrypted, webhook_secret_created_at,
              webhook_previous_secret_encrypted,
              webhook_previous_secret_expires_at
         FROM project_repos
        WHERE project_id = $1 AND provider = $2 AND is_active = TRUE
        ORDER BY created_at DESC
        LIMIT 1`,
      [projectId, providerId]
    );
    const row = result.rows[0];
    if (!row) {
      throw new NotFoundError(`No active ${providerId} repository connected to this project`);
    }

    const currentSecretUsable = row.webhook_secret_encrypted
      ? decryptable(row.webhook_secret_encrypted)
      : null;
    const previousSecretUsable = row.webhook_previous_secret_encrypted
      ? decryptable(row.webhook_previous_secret_encrypted)
      : null;
    return {
      provider: providerId,
      configured: Boolean(row.webhook_secret_encrypted),
      webhookUrl: this._webhookUrl(providerId, projectId, baseUrl),
      createdAt: row.webhook_secret_created_at || null,
      currentSecretUsable,
      previousSecretUsable,
      previousSecretExpiresAt: activePreviousSecretExpiry(
        row.webhook_previous_secret_expires_at,
        previousSecretUsable,
        currentSecretUsable
      ),
    };
  }

  /**
   * fg-78 (fg-72 D4): clear previous webhook secrets after their grace expires.
   * Expired values are already ignored at verification; this only removes the
   * stored ciphertext and leaves the current secret untouched.
   */
  async cleanupExpiredWebhookSecrets({
    now = new Date(),
    batchSize = webhookSecretCleanupBatchSize(),
    maxBatches = webhookSecretCleanupMaxBatches(),
  } = {}) {
    const at = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(at.getTime())) {
      throw new TypeError('now must be a valid date');
    }
    const batch = clampInt(
      batchSize,
      DEFAULT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE,
      1,
      MAX_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE
    );
    const cap = clampInt(
      maxBatches,
      DEFAULT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES,
      1,
      MAX_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES
    );

    let cleared = 0;
    let pass = 0;
    for (; pass < cap; pass += 1) {
      let result;
      try {
        result = await pool.query(
          CLEANUP_EXPIRED_WEBHOOK_SECRETS_SQL,
          [at, batch]
        );
      } catch (error) {
        // The committed batches stay cleared; let the caller account for them
        // even though this pass rejects.
        if (error && typeof error === 'object') {
          error.cleared = cleared;
        }
        throw error;
      }
      const count = result.rowCount || 0;
      cleared += count;
      // A partial batch means the table is drained for this cutoff.
      if (count < batch) break;
    }
    // fg-119 (fg-117 D1): a full final batch means the cap stopped the pass
    // early, so more expired secrets may still be waiting for the next tick.
    if (pass === cap) {
      logger.warn(
        `Webhook secret cleanup reached the ${cap}-batch cap after clearing `
          + `${cleared}; more expired secrets may remain.`,
        { cleared, batchSize: batch, maxBatches: cap }
      );
    }
    return cleared;
  }

  _webhookProvider(provider) {
    const providerId = gitProviders.normalizeProviderId(provider);
    const capabilities = gitProviders.getCapabilities(providerId);
    if (!capabilities.supportsWebhooks) {
      throw new ValidationError(`Webhooks are not supported for ${providerId}`);
    }
    return providerId;
  }

  _webhookUrl(providerId, projectId, baseUrl) {
    const base = String(baseUrl || process.env.GIT_WEBHOOK_BASE_URL || '')
      .trim()
      .replace(/\/+$/, '');
    if (!base) return null;
    return `${base}/api/v1/git/webhooks/${projectId}/${providerId}`;
  }

  async readFile(projectId, path, ref = null, { repo = null, provider = null } = {}) {
    const connected = await this._requireRepo(projectId, repo, { provider });
    return this._withProvider(
      projectId,
      (providerInstance) => providerInstance.getFileContent(connected, path, ref),
      { repo: connected, provider }
    );
  }

  async createBranch(projectId, ticketId, { repo = null, provider = null } = {}) {
    const connected = await this._requireRepo(projectId, repo, { provider });
    const ticket = await this._ticketForProject(ticketId, projectId);
    const { branch: baseBranch } = await BaseBranchResolver.resolve(projectId, {
      repo: connected,
    });
    // The provider creates the ticket branch from its default branch; point it
    // at the resolved base so a project/profile override is honoured.
    const target = {
      ...connected,
      defaultBranch: baseBranch,
      default_branch: baseBranch,
    };

    const branchName = await this._withProvider(
      projectId,
      (providerInstance) => providerInstance.createBranch(target, ticket.id, ticket.title),
      { repo: connected, provider }
    );

    await pool.query(
      'UPDATE tickets SET branch_name = $1, updated_at = NOW() WHERE id = $2',
      [branchName, ticketId]
    );

    return { branchName, ticketId };
  }

  async createReviewRequest(
    projectId,
    ticketId,
    description,
    { repo = null, provider = null, headBranch = null, baseBranch = null } = {}
  ) {
    const connected = await this._requireRepo(projectId, repo, { provider });
    const ticket = await this._ticketForProject(ticketId, projectId);
    // The harness pushes the branch itself and passes it; human callers use
    // the branch recorded by the branch endpoint.
    const branchName = headBranch || ticket.branchName;
    if (!branchName) {
      throw new ValidationError('No branch created for this ticket yet');
    }
    // The agent passes the active profile's base; human callers and the
    // no-profile path use the shared resolver.
    let effectiveBase = baseBranch;
    if (!effectiveBase) {
      const resolved = await BaseBranchResolver.resolve(projectId, {
        repo: connected,
      });
      effectiveBase = resolved.branch;
    }
    if (effectiveBase === branchName) {
      throw new ValidationError('The review head and base branch must differ');
    }

    if (headBranch && headBranch !== ticket.branchName) {
      await pool.query(
        'UPDATE tickets SET branch_name = $1, updated_at = NOW() WHERE id = $2',
        [branchName, ticketId]
      );
    }

    // Repo profiles and the project override choose the base branch per
    // ticket; providers read the repo's default branch, so override it here.
    const target = {
      ...connected,
      defaultBranch: effectiveBase,
      default_branch: effectiveBase,
    };

    const review = await this._withProvider(
      projectId,
      (providerInstance) => providerInstance.createReviewRequest(
        target, ticket.id, ticket.title, branchName,
        description || ticket.description
      ),
      { repo: connected, provider }
    );

    if (!review) {
      // Branch-only providers (local bare/SSH) publish branch + SHA; the agent
      // records the SHA and the ticket still moves to review through reconcile.
      return { ticketId, branchName };
    }

    // A self-hosted provider is untrusted input: keep only http(s) URLs, and
    // for self-hosted rows only the connected provider origin. A dropped URL
    // leaves the ticket with branch evidence instead of a dangerous link.
    const safeUrl = gitProviders.safeReviewUrl(
      review.url, connected.providerBaseUrl || null);
    if (!safeUrl && review.url) {
      logger.warn(`Dropped an unsafe review URL for ticket ${ticketId}`);
    }
    const safeReview = { ...review, url: safeUrl };

    await pool.query(
      'UPDATE tickets SET pr_url = $1, pr_state = $2, updated_at = NOW() WHERE id = $3',
      [safeReview.url, safeReview.state, ticketId]
    );

    return { ...safeReview, ticketId };
  }

  async deleteBranch(projectId, ticketId, { repo = null, provider = null } = {}) {
    const connected = await this._requireRepo(projectId, repo, { provider });
    const ticket = await this._ticketForProject(ticketId, projectId);
    if (!ticket.branchName) return { success: true, message: 'No branch to delete' };

    try {
      await this._withProvider(
        projectId,
        (providerInstance) => providerInstance.deleteBranch(connected, ticket.branchName),
        { repo: connected, provider }
      );
    } catch (error) {
      if (error instanceof ValidationError) {
        throw error;
      }
      logger.warn(`Failed to delete branch ${ticket.branchName}:`, error.message);
    }

    await pool.query(
      'UPDATE tickets SET branch_name = NULL, pr_url = NULL, pr_state = NULL, updated_at = NOW() WHERE id = $1',
      [ticketId]
    );

    return { success: true };
  }

  async listBranches(projectId, { repo = null, provider = null } = {}) {
    const connected = await this._requireRepo(projectId, repo, { provider });
    return this._withProvider(
      projectId,
      (providerInstance) => providerInstance.listBranches(connected),
      { repo: connected, provider }
    );
  }

  async listReviewRequests(projectId, { repo = null, provider = null } = {}) {
    const connected = await this._requireRepo(projectId, repo, { provider });
    const reviews = await this._withProvider(
      projectId,
      (providerInstance) => providerInstance.listReviewRequests(connected),
      { repo: connected, provider }
    );
    if (!Array.isArray(reviews)) return [];
    const baseUrl = connected.providerBaseUrl || null;
    return reviews.map((review) => ({
      ...review,
      url: gitProviders.safeReviewUrl(review.url, baseUrl),
    }));
  }

  async getReviewRequest(projectId, ticketId, { repo = null, provider = null } = {}) {
    const connected = await this._requireRepo(projectId, repo, { provider });
    const ticket = await this._ticketForProject(ticketId, projectId);
    if (!ticket.prUrl) {
      throw new ValidationError('No review request is linked to this ticket');
    }
    const reviewNumber = this._extractReviewNumber(ticket.prUrl);
    if (!reviewNumber) {
      throw new ValidationError('Could not resolve the review request number');
    }
    const review = await this._getReviewRequest(
      projectId, connected, reviewNumber, { provider });
    if (!review) return null;
    return { ...review, ticketId };
  }

  /**
   * fg-159: publish or update a marker-keyed QA report on the ticket's review
   * through the connected provider. The provider implementation updates an
   * existing marker comment/review in place so reruns replace the old report.
   */
  async publishReviewReport(projectId, ticketId, {
    marker, headSha, body, provider = null,
  } = {}) {
    const connected = await this._requireRepo(projectId, null, { provider });
    const ticket = await this._ticketForProject(ticketId, projectId);
    if (!ticket.prUrl) {
      throw new ValidationError('No review request is linked to this ticket');
    }
    const reviewNumber = this._extractReviewNumber(ticket.prUrl);
    const result = await this._withProvider(
      projectId,
      (providerInstance) => (
        typeof providerInstance.publishReviewReport === 'function'
          ? providerInstance.publishReviewReport(connected, reviewNumber, {
            marker, headSha, body,
          })
          : null
      ),
      { repo: connected, provider }
    );
    if (!result) {
      throw new ValidationError('The Git provider does not support review reports');
    }
    return {
      ...result,
      ticketId,
      reviewNumber,
      provider: connected.provider || provider || null,
    };
  }

  /**
   * fg-67: read any review in the project repository by number. The rollback
   * reconciler uses it for the revert PR/MR, which is not the ticket's PR.
   */
  async getReviewRequestByNumber(projectId, reviewNumber, {
    repo = null,
    provider = null,
  } = {}) {
    const number = Number(reviewNumber);
    if (!Number.isInteger(number) || number <= 0) {
      throw new ValidationError(`Invalid review number: ${reviewNumber}`);
    }
    const connected = await this._requireRepo(projectId, repo, { provider });
    return this._getReviewRequest(projectId, connected, number, { provider });
  }

  async _getReviewRequest(projectId, connected, reviewNumber, { provider = null } = {}) {
    const review = await this._withProvider(
      projectId,
      (providerInstance) => (
        typeof providerInstance.getReviewRequest === 'function'
          ? providerInstance.getReviewRequest(connected, reviewNumber)
          : null
      ),
      { repo: connected, provider }
    );
    if (!review || !review.branch || !review.headSha) return null;
    return {
      ...review,
      provider: connected.provider || provider || null,
      url: gitProviders.safeReviewUrl(review.url, connected.providerBaseUrl || null),
    };
  }

  /**
   * fg-36c (FR5): read the checks attached to the ticket's review head.
   * A provider without a checks API returns null and the caller fails closed.
   */
  async getReviewChecks(projectId, ticketId, { repo = null, provider = null } = {}) {
    const connected = await this._requireRepo(projectId, repo, { provider });
    const ticket = await this._ticketForProject(ticketId, projectId);
    if (!ticket.prUrl) {
      throw new ValidationError('No review request is linked to this ticket');
    }
    const reviewNumber = this._extractReviewNumber(ticket.prUrl);
    const result = await this._withProvider(
      projectId,
      (providerInstance) => (
        typeof providerInstance.getReviewChecks === 'function'
          ? providerInstance.getReviewChecks(connected, reviewNumber)
          : null
      ),
      { repo: connected, provider }
    );
    if (!result) {
      throw new ValidationError('The Git provider does not support review checks');
    }
    return {
      ...result,
      reviewNumber,
      provider: connected.provider || provider || null,
    };
  }

  /**
   * fg-36d2 (FR9): open a revert PR/MR for the ticket's merged review. A
   * provider without a revert API returns null and the caller fails closed.
   */
  async revertReview(projectId, ticketId, {
    repo = null,
    provider = null,
    expectedMergeCommitSha = null,
  } = {}) {
    const connected = await this._requireRepo(projectId, repo, { provider });
    const ticket = await this._ticketForProject(ticketId, projectId);
    if (!ticket.prUrl) {
      throw new ValidationError('No review request is linked to this ticket');
    }
    const reviewNumber = this._extractReviewNumber(ticket.prUrl);
    const result = await this._withProvider(
      projectId,
      (providerInstance) => (
        typeof providerInstance.revertReview === 'function'
          ? providerInstance.revertReview(connected, reviewNumber, {
            expectedMergeCommitSha,
          })
          : null
      ),
      { repo: connected, provider }
    );
    if (!result) {
      throw new ValidationError('The Git provider does not support review reverts');
    }
    return {
      ...result,
      reviewNumber,
      provider: connected.provider || provider || null,
    };
  }

  /**
   * fg-36d1: read the checks attached to a commit (the recorded merge
   * commit). Unlike the review checks this is project-scoped, not ticket-scoped,
   * because post-merge verification has no open review to resolve.
   */
  async getCommitChecks(projectId, commitSha, { repo = null, provider = null } = {}) {
    const connected = await this._requireRepo(projectId, repo, { provider });
    const result = await this._withProvider(
      projectId,
      (providerInstance) => (
        typeof providerInstance.getCommitChecks === 'function'
          ? providerInstance.getCommitChecks(connected, commitSha)
          : null
      ),
      { repo: connected, provider }
    );
    if (!result) {
      throw new ValidationError('The Git provider does not support commit checks');
    }
    return {
      ...result,
      projectId: Number(projectId),
      provider: connected.provider || provider || null,
    };
  }

  /**
   * fg-114: read the deployment status for a merge commit in an environment.
   * A provider without a deployments API returns null and the verifier fails
   * closed.
   */
  async getDeploymentStatus(projectId, commitSha, environment, {
    repo = null,
    provider = null,
  } = {}) {
    const connected = await this._requireRepo(projectId, repo, { provider });
    const result = await this._withProvider(
      projectId,
      (providerInstance) => (
        typeof providerInstance.getDeploymentStatus === 'function'
          ? providerInstance.getDeploymentStatus(connected, commitSha, environment)
          : null
      ),
      { repo: connected, provider }
    );
    if (!result) {
      throw new ValidationError('The Git provider does not support deployments');
    }
    return {
      ...result,
      projectId: Number(projectId),
      provider: connected.provider || provider || null,
    };
  }

  /**
   * fg-36c (FR7): merge the ticket's review request. The provider call is
   * pinned to `expectedHeadSha`; an unsupported provider returns null and the
   * merge gate refuses before any state changes.
   */
  async mergeReview(projectId, ticketId, {
    repo = null,
    provider = null,
    method = 'squash',
    expectedHeadSha = null,
    commitTitle = null,
    commitMessage = null,
  } = {}) {
    const connected = await this._requireRepo(projectId, repo, { provider });
    const ticket = await this._ticketForProject(ticketId, projectId);
    if (!ticket.prUrl) {
      throw new ValidationError('No review request is linked to this ticket');
    }
    const reviewNumber = this._extractReviewNumber(ticket.prUrl);
    const result = await this._withProvider(
      projectId,
      (providerInstance) => (
        typeof providerInstance.mergeReview === 'function'
          ? providerInstance.mergeReview(connected, reviewNumber, {
            method,
            expectedHeadSha,
            commitTitle,
            commitMessage,
          })
          : null
      ),
      { repo: connected, provider }
    );
    if (!result) {
      throw new ValidationError('The Git provider does not support review merges');
    }
    return {
      ...result,
      reviewNumber,
      provider: connected.provider || provider || null,
    };
  }

  /**
   * fg-36b: merge the base branch into the ticket's review branch without
   * force. The provider pins the current head when `expectedHeadSha` is set.
   */
  async updateReviewBranch(projectId, ticketId, {
    repo = null, provider = null, expectedHeadSha = null,
  } = {}) {
    const connected = await this._requireRepo(projectId, repo, { provider });
    const ticket = await this._ticketForProject(ticketId, projectId);
    if (!ticket.prUrl) {
      throw new ValidationError('No review request is linked to this ticket');
    }
    const reviewNumber = this._extractReviewNumber(ticket.prUrl);
    if (!reviewNumber) {
      throw new ValidationError('Could not resolve the review request number');
    }
    return this._withProvider(
      projectId,
      (providerInstance) => (
        typeof providerInstance.updateReviewBranch === 'function'
          ? providerInstance.updateReviewBranch(connected, reviewNumber, {
            expectedHeadSha,
          })
          : null
      ),
      { repo: connected, provider }
    );
  }

  async getReviewDiff(projectId, ticketId, { repo = null, provider = null } = {}) {
    const connected = await this._requireRepo(projectId, repo, { provider });
    const ticket = await this._ticketForProject(ticketId, projectId);
    if (!ticket.prUrl) throw new ValidationError('No PR linked to this ticket');

    const reviewNumber = this._extractReviewNumber(ticket.prUrl);
    return this._withProvider(
      projectId,
      (providerInstance) => providerInstance.getReviewDiff(connected, reviewNumber),
      { repo: connected, provider }
    );
  }

  async _ticketForProject(ticketId, projectId) {
    const ticket = await Ticket.findById(ticketId);
    if (!ticket) throw new NotFoundError('Ticket not found');
    if (String(ticket.projectId) !== String(projectId)) {
      throw new ValidationError('Ticket does not belong to this project');
    }
    return ticket;
  }

  async _requireRepo(projectId, repo = null, { provider = null } = {}) {
    const connected = repo || await this.getRepo(projectId, { provider });
    if (!connected) {
      throw new ValidationError('No repository connected to this project');
    }
    return connected;
  }

  async _getRepoRow(projectId, { provider = null } = {}) {
    const result = provider
      ? await pool.query(
        `SELECT * FROM project_repos
         WHERE project_id = $1 AND provider = $2 AND is_active = TRUE
         ORDER BY created_at DESC LIMIT 1`,
        [projectId, provider]
      )
      : await pool.query(
        `SELECT * FROM project_repos
         WHERE project_id = $1 AND is_active = TRUE
         ORDER BY created_at DESC LIMIT 1`,
        [projectId]
      );
    return result.rows[0] || null;
  }

  /**
   * Build a provider for backend-initiated operations. GitHub App mode mints a
   * repo-scoped installation token; PAT/self-hosted modes decrypt the stored
   * credential. The factory receives the credential, base URL and auth mode.
   */
  async _createProvider(repo, projectId, { provider = null } = {}) {
    const providerId = repo?.provider || provider || 'github';
    if (providerId === 'github') {
      if (GitHubAppAuthService.getAuthMode() === 'app') {
        const token = await GitHubAppAuthService.mintToken(projectId, {
          operation: 'backend',
        });
        return gitProviders.registry.get('github', {
          credential: token.token,
          baseUrl: repo?.providerBaseUrl || null,
          authMode: 'app',
        });
      }
      if (!GitHubAppAuthService.isPatAllowed()) {
        throw new ForbiddenError(
          'PAT fallback is disabled; configure a GitHub App or set ALLOW_PAT=true for local development'
        );
      }
      await GitHubAppAuthService.assertProjectEnabled(projectId);
      const connected = repo || await this.getRepo(projectId, { provider: 'github' });
      if (!connected) throw new ValidationError('No repository connected to this project');
      let encrypted = connected.accessTokenEncrypted;
      let baseUrl = connected.providerBaseUrl || null;
      if (!encrypted) {
        const row = await this._getRepoRow(projectId, { provider: 'github' });
        encrypted = row?.access_token_encrypted || null;
        baseUrl = baseUrl || row?.provider_base_url || null;
      }
      if (!encrypted) {
        throw new ValidationError('No repository connected to this project');
      }
      return gitProviders.registry.get('github', {
        credential: decrypt(encrypted),
        baseUrl,
        authMode: 'pat',
      });
    }

    const row = await this._getRepoRow(projectId, { provider: providerId });
    if (!row) throw new ValidationError('No repository connected to this project');
    const authMode = row.auth_mode || repo?.authMode || 'pat';
    const encrypted = authMode === 'ssh' ? row.ssh_key_encrypted : row.access_token_encrypted;
    return gitProviders.registry.get(providerId, {
      credential: encrypted ? decrypt(encrypted) : null,
      baseUrl: row.provider_base_url || null,
      authMode,
    });
  }

  async _withProvider(projectId, operation, { repo = null, provider = null } = {}) {
    let providerInstance = await this._createProvider(repo, projectId, { provider });
    try {
      return await operation(providerInstance);
    } catch (error) {
      if (GitHubAppAuthService.getAuthMode() !== 'app' || !this._isAuthError(error)) {
        throw error;
      }
      GitHubAppAuthService.clearCacheForProject(projectId);
      providerInstance = await this._createProvider(repo, projectId, { provider });
      return operation(providerInstance);
    }
  }

  _isAuthError(error) {
    const message = String(error && error.message ? error.message : error);
    return /authentication failed|bad credentials|invalid or expired token|\b401\b/i
      .test(message);
  }

  _extractReviewNumber(prUrl) {
    // GitHub uses /pull/<n>, Forgejo/Gitea use /pulls/<n>, and GitLab uses
    // /-/merge_requests/<iid>.
    const match = String(prUrl || '').match(
      /\/(?:pull|pulls|merge_requests)\/(\d+)\/?$/);
    if (!match) throw new ValidationError(`Invalid PR URL: ${prUrl}`);
    return parseInt(match[1], 10);
  }

  _formatRepoResult(row) {
    return {
      id: row.id,
      projectId: row.project_id,
      provider: row.provider || 'github',
      repoUrl: row.repo_url,
      defaultBranch: row.default_branch,
      isActive: row.is_active,
      providerBaseUrl: row.provider_base_url || null,
      providerProjectId: row.provider_project_id || null,
      authMode: row.provider === 'github' || !row.provider
        ? GitHubAppAuthService.getAuthMode()
        : (row.auth_mode || null),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

const instance = new GitProjectService();

/**
 * fg-78: run the expired previous-secret cleanup once immediately, then on the
 * configured interval (daily by default).
 * Returns a stop function for graceful shutdown.
 */
function startWebhookSecretCleanup({
  intervalMs = webhookSecretCleanupIntervalMs(),
  service = instance,
  log = logger,
  metrics = webhookSecretMetrics,
} = {}) {
  const tick = () => {
    service.cleanupExpiredWebhookSecrets()
      .then((cleared) => {
        if (cleared > 0) {
          metrics.recordCleared(cleared);
          log.info(`Cleared ${cleared} expired webhook previous secret(s).`);
        }
      })
      .catch((error) => {
        const partial = Number(error && error.cleared) || 0;
        if (partial > 0) metrics.recordCleared(partial);
        log.error('Webhook secret cleanup failed:', error.message);
      });
  };
  tick();
  const interval = Math.max(
    1,
    Number(intervalMs) || WEBHOOK_SECRET_CLEANUP_INTERVAL_MS
  );
  const timer = setInterval(tick, interval);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return () => clearInterval(timer);
}

module.exports = instance;
module.exports.GitProjectService = GitProjectService;
module.exports.startWebhookSecretCleanup = startWebhookSecretCleanup;
module.exports.WEBHOOK_SECRET_CLEANUP_INTERVAL_MS = WEBHOOK_SECRET_CLEANUP_INTERVAL_MS;
