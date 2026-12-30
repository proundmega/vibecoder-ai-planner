const crypto = require('crypto');
const { pool } = require('../db');
const gitProviders = require('../providers/git');
const { decrypt } = require('../utils/crypto');
const { redactText } = require('../utils/harnessRedaction');
const { AppError, ConflictError, NotFoundError, ValidationError } = require('../errors/HttpError');
const FixDispatchService = require('./FixDispatchService');
const FixRequestService = require('./FixRequestService');
const NotificationService = require('./NotificationService');
const logger = require('../utils/logger');
const { webhookSecretGraceSeconds } = require('../utils/webhookSecretGrace');

const ENABLED = new Set(['true', '1', 'yes', 'on']);
const DISABLED = new Set(['false', '0', 'no', 'off']);
const TERMINAL_STATES = new Set(['open', 'draft', 'merged', 'closed']);
const DEFAULT_RECEIVED_STALE_SECONDS = 300;
const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;
const MAX_REVIEW_FEEDBACK = 4000;

function parseEnabled(value, nodeEnv) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return String(nodeEnv || '').toLowerCase() !== 'production';
  }
  const normalized = String(value).trim().toLowerCase();
  if (ENABLED.has(normalized)) return true;
  if (DISABLED.has(normalized)) return false;
  return false;
}

const webhooksEnabled = () => parseEnabled(process.env.GIT_WEBHOOKS_ENABLED, process.env.NODE_ENV);
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

function receivedStaleMs() {
  const raw = process.env.GIT_WEBHOOK_RECEIVED_STALE_SECONDS;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_RECEIVED_STALE_SECONDS * 1000;
  }
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) {
    return DEFAULT_RECEIVED_STALE_SECONDS * 1000;
  }
  return seconds * 1000;
}

function bodyBuffer(rawBody) {
  if (Buffer.isBuffer(rawBody)) return rawBody;
  if (typeof rawBody === 'string') return Buffer.from(rawBody, 'utf8');
  return Buffer.from(rawBody === undefined || rawBody === null ? '' : JSON.stringify(rawBody), 'utf8');
}

function headerValue(headers, names) {
  if (!headers || typeof headers !== 'object') return null;
  const keys = Object.keys(headers);
  for (const name of names) {
    const key = keys.find(candidate => candidate.toLowerCase() === name);
    if (!key) continue;
    const value = headers[key];
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === 'string' && first.trim()) return first;
  }
  return null;
}

const eventHeader = headers => headerValue(headers, [
  'x-github-event', 'x-gitlab-event', 'x-forgejo-event', 'x-gitea-event',
]);
const deliveryHeader = headers => headerValue(headers, [
  'x-github-delivery', 'x-gitlab-event-uuid', 'x-forgejo-delivery', 'x-gitea-delivery',
]);

function payloadAction(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (typeof payload.action === 'string' && payload.action) return payload.action;
  const attributes = payload.object_attributes;
  return attributes && typeof attributes.action === 'string' ? attributes.action : null;
}

function eventDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function firstText(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}

function roundValue(value) {
  const round = value == null ? 0 : Number(value);
  return Number.isInteger(round) && round >= 0 ? round : 0;
}

/**
 * The fixer prompt must contain the review context, not just "a review
 * happened". Keep the provider body only after redaction and a size bound; the
 * review URL/number is always included so a truncated body can be opened.
 */
function handoffConflictReason(error) {
  const message = String((error && error.message) || '');
  if (/active fix request/i.test(message)) return 'fix_request_exists';
  if (/ticket (?:must|phase must) be in review/i.test(message)) {
    return 'ticket_not_in_review';
  }
  return 'review_base_moved';
}

function reviewFeedback(providerId, event, reviewUrl, reviewNumber) {
  const parts = [`${providerId} review requested changes`];
  if (reviewUrl) parts.push(`Review: ${reviewUrl}`);
  else if (reviewNumber != null) parts.push(`Review #${reviewNumber}`);
  const body = typeof event.reviewBody === 'string' ? event.reviewBody.trim() : '';
  const safe = body ? redactText(body).trim() : '';
  if (safe) {
    parts.push(`Findings:\n${safe.length > MAX_REVIEW_FEEDBACK
      ? `${safe.slice(0, MAX_REVIEW_FEEDBACK)}…`
      : safe}`);
  } else {
    parts.push('No review body was provided; open the review for details.');
  }
  return parts.join('\n\n');
}

/** Path part of an http(s), ssh://, git:// or scp-like Git URL. */
function urlPath(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^git@[^:]+:/i.test(raw)) return raw.slice(raw.indexOf(':') + 1);
  try {
    const url = new URL(raw);
    if (!['http:', 'https:', 'ssh:', 'git:'].includes(url.protocol)) return null;
    return url.pathname;
  } catch {
    return null;
  }
}

/**
 * Provider payloads carry an owner/repo (or group/sub/repo) identity while the
 * connected row stores a clone URL, possibly below a self-hosted base path.
 * Strip the configured base path, the `.git` suffix and slashes before
 * comparing. The result is provider-agnostic.
 */
function canonicalRepoIdentity(repoUrl, baseUrl = null) {
  // The payload carries a bare owner/repo (or group/sub/repo) identity; the
  // connected row carries a URL. Accept both.
  let path = urlPath(repoUrl);
  if (path === null) path = String(repoUrl || '').trim();
  if (!path) return null;
  const basePath = baseUrl ? urlPath(baseUrl) : null;
  const cleanBase = basePath ? basePath.replace(/\/+$/, '') : '';
  if (cleanBase) {
    if (path === cleanBase) path = '';
    else if (path.startsWith(`${cleanBase}/`)) path = path.slice(cleanBase.length);
  }
  const identity = String(path)
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase();
  return identity || null;
}

/**
 * Ticket PR URLs may differ by trailing slash or query/fragment. Keep the
 * scheme/host/path so a URL never matches across providers or repositories.
 * The SQL lookup uses the same normal form.
 */
function normalizeUrlKey(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    const path = url.pathname.replace(/\/+$/, '');
    if (!path) return null;
    return `${url.protocol}//${url.host}${path}`.toLowerCase();
  } catch {
    return null;
  }
}

const PR_URL_KEY_SQL = "lower(rtrim(btrim(split_part(split_part(pr_url, '?', 1), '#', 1)), '/'))";

const unsupported = () => new AppError('Webhook provider is not supported', 401, 'WEBHOOK_UNSUPPORTED');
const unauthorized = () => new AppError('Webhook is not configured for this repository', 401, 'WEBHOOK_UNAUTHORIZED');
const failed = message => new AppError(message, 500, 'WEBHOOK_FAILED');

const MAX_DELIVERY_ID = 9223372036854775807n;
const DELIVERY_ID_RE = /^[1-9]\d{0,18}$/;

/** fg-65: canonical positive bigint cursor, bounded to the BIGSERIAL range. */
function parseDeliveryCursor(value) {
  if (value === null || value === undefined || value === '') return null;
  const cursor = String(value);
  if (!DELIVERY_ID_RE.test(cursor) || BigInt(cursor) > MAX_DELIVERY_ID) {
    throw new ValidationError('before must be a positive delivery id');
  }
  return cursor;
}

/** fg-65: audit fields only; the payload hash and body never leave the table. */
function mapDeliveryRow(row) {
  return {
    id: String(row.id),
    deliveryId: row.delivery_id,
    event: row.event,
    action: row.action ?? null,
    outcome: row.outcome,
    ticketId: row.ticket_id === null || row.ticket_id === undefined
      ? null
      : String(row.ticket_id),
    reviewNumber: row.review_number ?? null,
    errorCode: row.error_code ?? null,
    eventAt: row.event_at ?? null,
    receivedAt: row.received_at,
    processedAt: row.processed_at ?? null,
  };
}

class GitWebhookService {
  /**
   * fg-65: owner-facing delivery audit. Reads the newest rows for the active
   * repository of one provider; the payload hash and body are never selected.
   */
  async listDeliveries(
    projectId,
    providerParam,
    { limit = 20, before = null, outcome = null, event = null, ticketId = null } = {}
  ) {
    const providerId = gitProviders.normalizeProviderId(providerParam);
    const capabilities = gitProviders.getCapabilities(providerId);
    if (!capabilities.supportsWebhooks) {
      throw new ValidationError(`Webhooks are not supported for ${providerId}`);
    }

    const cursor = parseDeliveryCursor(before);
    const pageSize = Math.min(Math.max(Number(limit) || 20, 1), 100);

    const repo = await pool.query(
      `SELECT id
         FROM project_repos
        WHERE project_id = $1 AND provider = $2 AND is_active = TRUE
        ORDER BY created_at DESC
        LIMIT 1`,
      [projectId, providerId]
    );
    const repoRow = repo.rows[0];
    if (!repoRow) {
      throw new NotFoundError(`No active ${providerId} repository connected to this project`);
    }

    const params = [projectId, repoRow.id];
    let where = 'project_id = $1 AND repo_id = $2';
    // fg-70: additive filters, always bind parameters and always scoped by
    // project/repo above. An unknown outcome is rejected by Joi, not here.
    if (outcome !== null && outcome !== undefined && outcome !== '') {
      params.push(outcome);
      where += ` AND outcome = $${params.length}`;
    }
    if (event !== null && event !== undefined && event !== '') {
      params.push(event);
      where += ` AND event = $${params.length}`;
    }
    if (ticketId !== null && ticketId !== undefined && ticketId !== '') {
      params.push(String(ticketId));
      where += ` AND ticket_id = $${params.length}::bigint`;
    }
    if (cursor !== null) {
      params.push(cursor);
      where += ` AND id < $${params.length}::bigint`;
    }
    params.push(pageSize + 1);

    const result = await pool.query(
      `SELECT id, delivery_id, event, action, outcome, ticket_id, review_number,
              error_code, event_at, received_at, processed_at
         FROM git_webhook_deliveries
        WHERE ${where}
        ORDER BY id DESC
        LIMIT $${params.length}`,
      params
    );

    const deliveries = result.rows.slice(0, pageSize).map(mapDeliveryRow);
    return {
      provider: providerId,
      deliveries,
      hasMore: result.rows.length > pageSize,
    };
  }

  /**
   * Phase B2a audit path: verify, parse, normalize and record the delivery.
   * Kept separate from the binding path so the delivery core can be exercised
   * (and audited) without a ticket.
   */
  async receive(projectId, providerParam, headers, rawBody) {
    const ingested = await this._ingest(projectId, providerParam, headers, rawBody);
    if (ingested.duplicate) return this._response(ingested.row, ingested.providerId, true);

    if (!ingested.parsed) {
      await this._finish(ingested.row.id, 'failed', { errorCode: 'invalid_json' });
      throw new AppError('Invalid webhook payload', 400, 'INVALID_JSON');
    }

    if (!ingested.normalized) {
      const finished = await this._finish(ingested.row.id, 'ignored', {
        errorCode: 'unsupported_event',
        eventAt: ingested.eventAt,
      });
      logger.info('Git webhook ignored', {
        provider: ingested.providerId,
        event: ingested.event,
        action: ingested.action,
        outcome: 'ignored',
        reason: 'unsupported_event',
        deliveryId: ingested.row.delivery_id,
      });
      return this._response(finished, ingested.providerId, false);
    }

    const finished = await this._finish(ingested.row.id, 'ignored', {
      errorCode: 'ticket_binding_pending',
      reviewNumber: ingested.normalized.number ?? null,
      eventAt: ingested.eventAt,
    });
    logger.info('Git webhook ignored', {
      provider: ingested.providerId,
      event: ingested.event,
      action: ingested.action,
      outcome: 'ignored',
      reason: 'ticket_binding_pending',
      deliveryId: ingested.row.delivery_id,
    });
    return this._response(
      finished, ingested.providerId, false, ingested.event, ingested.action
    );
  }

  /**
   * Phase B2b path used by the HTTP receiver: the B2a core plus repository
   * binding, ticket lookup and `tickets.pr_state` application.
   */
  async receiveAndBind(projectId, providerParam, headers, rawBody) {
    const ingested = await this._ingest(projectId, providerParam, headers, rawBody);
    if (ingested.duplicate) return this._response(ingested.row, ingested.providerId, true);

    if (!ingested.parsed) {
      await this._finish(ingested.row.id, 'failed', { errorCode: 'invalid_json' });
      throw new AppError('Invalid webhook payload', 400, 'INVALID_JSON');
    }

    const {
      repo, providerId, row, normalized, event, action, eventAt,
    } = ingested;

    if (!normalized) {
      const finished = await this._finish(row.id, 'ignored', {
        errorCode: 'unsupported_event',
        eventAt,
      });
      return this._response(finished, providerId, false, event, action);
    }

    const expected = canonicalRepoIdentity(repo.repo_url, repo.provider_base_url);
    const actual = canonicalRepoIdentity(normalized.repository);
    if (!expected || !actual || expected !== actual) {
      const finished = await this._finish(row.id, 'ignored', {
        errorCode: 'repository_mismatch',
        reviewNumber: normalized.number ?? null,
        eventAt,
      });
      return this._response(finished, providerId, false, event, action);
    }

    const match = await this.findTicket(projectId, normalized);
    if (!match.ticket) {
      const finished = await this._finish(row.id, 'ignored', {
        errorCode: match.reason || 'ticket_not_found',
        reviewNumber: normalized.number ?? null,
        eventAt,
      });
      return this._response(finished, providerId, false, event, action);
    }

    const ticket = match.ticket;

    // Phase C: a human changes-requested review starts a fix only through the
    // existing fix-loop policy. Approval/comment/dismissal remain audit-only.
    if (normalized.state === 'review') {
      if (normalized.reviewDecision === 'changes_requested') {
        return this._handoffChangesRequested({
          repo, row, ticket, event: normalized, eventAt, providerId,
        });
      }
      const finished = await this._finish(row.id, 'ignored', {
        errorCode: 'review_audit_only',
        ticketId: ticket.id,
        reviewNumber: normalized.number ?? null,
        eventAt,
      });
      return this._response(finished, providerId, false, event, action);
    }

    if (!TERMINAL_STATES.has(normalized.state)) {
      const finished = await this._finish(row.id, 'ignored', {
        errorCode: 'unsupported_state',
        ticketId: ticket.id,
        reviewNumber: normalized.number ?? null,
        eventAt,
      });
      return this._response(finished, providerId, false, event, action);
    }

    return this._applyState({
      repo, row, ticket, event: normalized, eventAt, providerId,
    });
  }

  async _ingest(projectId, providerParam, headers, rawBody) {
    if (!webhooksEnabled()) {
      throw new AppError('Webhook ingestion is disabled', 404, 'WEBHOOKS_DISABLED');
    }
    let providerId;
    try {
      providerId = gitProviders.normalizeProviderId(providerParam);
    } catch {
      throw unsupported();
    }
    if (!gitProviders.getCapabilities(providerId).supportsWebhooks) throw unsupported();

    const body = bodyBuffer(rawBody);
    const repo = await this._resolveRepo(projectId, providerId);
    if (!repo || !repo.webhook_secret_encrypted) throw unauthorized();

    const provider = gitProviders.registry.get(providerId, {
      baseUrl: repo.provider_base_url || null,
      authMode: repo.auth_mode || 'pat',
      credential: null,
    });
    if (!gitProviders.supportsWebhookIngestion(provider)) throw unsupported();

    let secret;
    try {
      secret = decrypt(repo.webhook_secret_encrypted);
    } catch {
      throw unauthorized();
    }
    let verified = provider.verifyWebhook(headers, body, secret);
    if (!verified && repo.webhook_previous_secret_encrypted && webhookSecretGraceSeconds() > 0) {
      // fg-72: a rotation keeps the previous secret for a bounded grace
      // window so deliveries already signed before the provider receives the
      // new secret still verify. Only one previous generation is kept.
      // Setting the grace to 0 is an immediate kill switch for a stored
      // previous secret as well as for the next rotation.
      const expiresAt = repo.webhook_previous_secret_expires_at
        ? new Date(repo.webhook_previous_secret_expires_at).getTime()
        : 0;
      if (Number.isFinite(expiresAt) && expiresAt > Date.now()) {
        try {
          const previous = decrypt(repo.webhook_previous_secret_encrypted);
          verified = provider.verifyWebhook(headers, body, previous);
        } catch {
          verified = false;
        }
      }
    }
    if (!verified) throw unauthorized();

    const fallback = sha256(body);
    const rawEvent = eventHeader(headers) || 'unknown';

    let payload;
    try {
      payload = JSON.parse(body.toString('utf8'));
    } catch {
      const inserted = await this._insertOrRetry(
        repo,
        providerId,
        deliveryHeader(headers) || fallback,
        {
          event: rawEvent,
          action: null,
          eventAt: null,
          reviewNumber: null,
          payloadSha256: fallback,
        }
      );
      return {
        repo,
        providerId,
        ...inserted,
        parsed: false,
        normalized: null,
        event: rawEvent,
        action: null,
        eventAt: null,
      };
    }

    const normalized = provider.normalizeWebhookEvent(headers, payload);
    const event = normalized?.event || rawEvent;
    const action = normalized?.action || payloadAction(payload);
    const eventAt = eventDate(normalized?.eventAt) || new Date();
    const inserted = await this._insertOrRetry(
      repo,
      providerId,
      normalized?.deliveryId || deliveryHeader(headers) || fallback,
      {
        event,
        action,
        eventAt,
        reviewNumber: normalized?.number ?? null,
        payloadSha256: fallback,
      }
    );
    return {
      repo,
      providerId,
      ...inserted,
      parsed: true,
      normalized,
      event,
      action,
      eventAt,
    };
  }

  async _resolveRepo(projectId, providerId) {
    const result = await pool.query(
      `SELECT id, project_id, provider, repo_url, provider_base_url, auth_mode,
              webhook_secret_encrypted, webhook_previous_secret_encrypted,
              webhook_previous_secret_expires_at
         FROM project_repos
        WHERE project_id = $1 AND provider = $2 AND is_active = TRUE
        ORDER BY created_at DESC LIMIT 1`,
      [projectId, providerId]
    );
    return result.rows[0] || null;
  }

  /**
   * Insert one delivery row. A duplicate returns the stored row unless it is a
   * failed row or an abandoned `received` row (a crash left the delivery
   * unprocessed); those are retried so a retry can complete the state change.
   */
  async _insertOrRetry(repo, providerId, deliveryId, {
    event, action, eventAt, reviewNumber, payloadSha256,
  }) {
    let inserted;
    try {
      inserted = await pool.query(
        `INSERT INTO git_webhook_deliveries
           (repo_id, project_id, provider, delivery_id, event, action, outcome,
            review_number, event_at, payload_sha256)
         VALUES ($1, $2, $3, $4, $5, $6, 'received', $7, $8, $9)
         ON CONFLICT (repo_id, delivery_id) DO NOTHING RETURNING *`,
        [repo.id, repo.project_id, providerId, deliveryId, event, action,
          reviewNumber, eventAt, payloadSha256]
      );
    } catch {
      throw failed('Webhook delivery could not be recorded');
    }
    if (inserted.rows[0]) return { row: inserted.rows[0], duplicate: false };

    let existing;
    try {
      existing = await pool.query(
        'SELECT * FROM git_webhook_deliveries WHERE repo_id = $1 AND delivery_id = $2',
        [repo.id, deliveryId]
      );
    } catch {
      throw failed('Webhook delivery could not be read');
    }
    const row = existing.rows[0];
    if (!row) throw failed('Webhook delivery could not be recorded');
    if (!this._retryable(row)) return { row, duplicate: true };

    let reset;
    try {
      reset = await pool.query(
        `UPDATE git_webhook_deliveries
            SET outcome = $2, error_code = $3, processed_at = NULL
          WHERE id = $1 AND outcome = $4
          RETURNING *`,
        [row.id, 'received', null, row.outcome]
      );
    } catch {
      throw failed('Webhook delivery could not be updated');
    }
    if (!reset.rows[0]) {
      const current = await this._readDelivery(repo.id, deliveryId);
      return { row: current || row, duplicate: true };
    }
    return { row: reset.rows[0], duplicate: false };
  }

  _retryable(row) {
    if (!row) return false;
    if (row.outcome === 'failed') return true;
    if (row.outcome !== 'received') return false;
    const receivedAt = new Date(row.received_at || 0).getTime();
    return Number.isFinite(receivedAt) && Date.now() - receivedAt > receivedStaleMs();
  }

  async _readDelivery(repoId, deliveryId) {
    try {
      const result = await pool.query(
        'SELECT * FROM git_webhook_deliveries WHERE repo_id = $1 AND delivery_id = $2',
        [repoId, deliveryId]
      );
      return result.rows[0] || null;
    } catch {
      throw failed('Webhook delivery could not be read');
    }
  }

  async findTicket(projectId, event) {
    if (event.url) {
      const key = normalizeUrlKey(event.url);
      if (!key) return { reason: 'ticket_not_found' };
      const rows = await this._queryTickets(
        `SELECT id, status, phase, pr_state, pr_url, branch_name,
                reviewed_sha, review_round, fix_branch
           FROM tickets
          WHERE project_id = $1 AND deleted_at IS NULL AND pr_url IS NOT NULL
            AND ${PR_URL_KEY_SQL} = $2`,
        [projectId, key]
      );
      if (rows.length === 1) return { ticket: rows[0] };
      if (rows.length > 1) return { reason: 'ticket_ambiguous' };
      // A payload URL is authoritative: never fall back to a branch here, or a
      // webhook from another provider/repository could bind by branch name.
      return { reason: 'ticket_pr_mismatch' };
    }

    if (event.headBranch) {
      const rows = await this._queryTickets(
        `SELECT id, status, phase, pr_state, pr_url, branch_name,
                reviewed_sha, review_round, fix_branch
           FROM tickets
          WHERE project_id = $1 AND deleted_at IS NULL AND branch_name = $2
            AND (pr_url IS NULL OR btrim(pr_url) = '')`,
        [projectId, event.headBranch]
      );
      if (rows.length === 1) return { ticket: rows[0] };
      if (rows.length > 1) return { reason: 'ticket_ambiguous' };
    }
    return { reason: 'ticket_not_found' };
  }

  async _queryTickets(sql, params) {
    try {
      const result = await pool.query(sql, params);
      return result.rows;
    } catch {
      throw failed('Webhook ticket lookup failed');
    }
  }

  /**
   * fg-68 D4: a merged delivery is the earliest confirmation that the queue row
   * can be resolved, so start a project-scoped reconcile. Best-effort: the
   * periodic sweep remains the fallback and a failure never affects the webhook.
   */
  _reconcileQueueAfterMerge(projectId) {
    try {
      const MergeQueueService = require('./MergeQueueService');
      MergeQueueService.reconcileStale({ projectId, limit: 5 }).catch(error => {
        this._warnReconcileFailure(projectId, error);
      });
    } catch (error) {
      // A synchronous failure (bad export, load error) must not reach the
      // receiver's catch and mark an already-committed delivery failed.
      this._warnReconcileFailure(projectId, error);
    }
  }

  _warnReconcileFailure(projectId, error) {
    logger.warn(
      `Merge queue reconcile after a merged webhook failed for project ${projectId}: ${error && error.message}`
    );
  }

  /**
   * External PR head pushes update the provider head without creating a new
   * harness run. Enqueue QA for that exact webhook head so stale-SHA jobs are
   * superseded and required-QA does not wait for a nonexistent harness run.
   */
  async _syncQaForHeadPush(ticketId, event) {
    if (!event || !event.headSha || !['open', 'draft'].includes(event.state)) {
      return;
    }
    try {
      const QaVerificationService = require('./QaVerificationService');
      await QaVerificationService.enqueueForTicket(ticketId, {
        headSha: event.headSha,
        prUrl: event.url || null,
        headRef: event.headBranch || null,
      });
    } catch (error) {
      logger.warn(
        `QA enqueue after webhook head push failed for ticket ${ticketId}: ${error && error.message}`
      );
    }
  }

  /**
   * The stale check, ticket update and delivery finish run in one transaction
   * with a ticket row lock, so two concurrent deliveries cannot both observe
   * "no prior applied row" and let the older one win.
   */
  async _applyState({
    repo, row, ticket, event, eventAt, providerId,
  }) {
    let client;
    try {
      client = await pool.connect();
    } catch {
      throw failed('Webhook delivery could not be applied');
    }

    try {
      await client.query('BEGIN');
      const locked = await client.query(
        'SELECT id FROM tickets WHERE id = $1 AND project_id = $2 FOR UPDATE',
        [ticket.id, repo.project_id]
      );
      if (!locked.rows[0]) {
        const finished = await this._finishOn(client, row.id, 'ignored', {
          errorCode: 'ticket_not_found',
          eventAt,
        });
        await client.query('COMMIT');
        return this._response(finished, providerId, false, row.event, row.action);
      }

      const previous = await client.query(
        `SELECT COALESCE(event_at, received_at) AS at
           FROM git_webhook_deliveries
          WHERE repo_id = $1 AND ticket_id = $2 AND outcome = 'applied' AND id <> $3
          ORDER BY COALESCE(event_at, received_at) DESC, id DESC
          LIMIT 1`,
        [repo.id, ticket.id, row.id]
      );
      if (previous.rows[0]) {
        const previousAt = new Date(previous.rows[0].at).getTime();
        if (Number.isFinite(previousAt) && eventAt.getTime() < previousAt) {
          const finished = await this._finishOn(client, row.id, 'ignored', {
            errorCode: 'stale_event',
            ticketId: ticket.id,
            reviewNumber: event.number ?? null,
            eventAt,
          });
          await client.query('COMMIT');
          return this._response(finished, providerId, false, row.event, row.action);
        }
      }

      await client.query(
        'UPDATE tickets SET pr_state = $1, updated_at = NOW() WHERE id = $2 AND project_id = $3',
        [event.state, ticket.id, repo.project_id]
      );
      if (event.state === 'merged' || event.state === 'closed') {
        await NotificationService.createForGitEvent({
          projectId: repo.project_id,
          ticketId: ticket.id,
          provider: providerId,
          reviewUrl: event.url || ticket.pr_url || null,
          state: event.state,
          action: event.action || null,
          reason: null,
        }, { client });
      }
      const finished = await this._finishOn(client, row.id, 'applied', {
        ticketId: ticket.id,
        reviewNumber: event.number ?? null,
        eventAt,
      });
      await client.query('COMMIT');
      if (event.state === 'merged') {
        this._reconcileQueueAfterMerge(repo.project_id);
      }
      if (event.state === 'open' || event.state === 'draft') {
        await this._syncQaForHeadPush(ticket.id, event);
      }
      return this._response(
        finished, providerId, false, row.event, row.action, { state: event.state }
      );
    } catch {
      try {
        await client.query('ROLLBACK');
      } catch {
        // The connection is already unusable; the received row is retryable
        // after GIT_WEBHOOK_RECEIVED_STALE_SECONDS.
      }
      try {
        await this._finish(row.id, 'failed', {
          errorCode: 'processing_error',
          eventAt,
          reviewNumber: event.number ?? null,
        });
      } catch {
        // Keep the received row for stale recovery.
      }
      throw failed('Webhook delivery could not be applied');
    } finally {
      if (client) client.release();
    }
  }

  /**
   * Phase C changes-requested handoff. The preflight resolves the branch/SHA
   * without provider I/O; the transaction locks the ticket, applies the
   * existing fg-32 fix transition and writes the notification atomically.
   */
  async _handoffChangesRequested({
    repo, row, ticket, event, eventAt, providerId,
  }) {
    const projectId = repo.project_id;
    const ticketId = ticket.id;
    const reviewNumber = event.number ?? null;
    const reviewUrl = event.url || ticket.pr_url || null;

    let client;
    try {
      client = await pool.connect();
    } catch {
      throw failed('Webhook delivery could not be applied');
    }

    try {
      await client.query('BEGIN');
      const lockedResult = await client.query(
        `SELECT id, status, phase, branch_name, fix_branch, reviewed_sha,
                review_round, pr_url
           FROM tickets
          WHERE id = $1 AND project_id = $2
          FOR UPDATE`,
        [ticketId, projectId]
      );
      const locked = lockedResult.rows[0];
      if (!locked || locked.status !== 'review' || locked.phase !== 'review') {
        return this._ignoreHandoffInTransaction(client, {
          repo, row, ticket: locked || ticket, event, eventAt, providerId,
          reason: 'ticket_not_in_review',
        });
      }

      try {
        await FixDispatchService.assertCanCreate(ticketId, 'human', { db: client });
      } catch (error) {
        if (error instanceof ConflictError) {
          return this._ignoreHandoffInTransaction(client, {
            repo, row, ticket: locked, event, eventAt, providerId,
            reason: 'fix_loop_off',
          });
        }
        throw error;
      }

      const lockedResolution = await this._resolveHandoff(
        ticketId, locked, event, eventAt, client
      );
      if (lockedResolution.reason) {
        return this._ignoreHandoffInTransaction(client, {
          repo, row, ticket: locked, event, eventAt, providerId,
          reason: lockedResolution.reason,
        });
      }

      let result;
      try {
        result = await FixRequestService.createOrEnsureWithClient(
          client,
          ticketId,
          { feedback: reviewFeedback(providerId, event, reviewUrl, reviewNumber) },
          {
            branchResolution: lockedResolution.branchResolution,
            trustedBranchResolution: true,
            actorId: null,
            phaseMetadata: {
              source: 'webhook',
              provider: providerId,
              reviewNumber,
              reviewUrl,
            },
          }
        );
      } catch (error) {
        if (error instanceof ConflictError) {
          return this._ignoreHandoffInTransaction(client, {
            repo, row, ticket: locked, event, eventAt, providerId,
            reason: handoffConflictReason(error),
          });
        }
        throw error;
      }

      await NotificationService.createForGitEvent({
        projectId,
        ticketId,
        provider: providerId,
        reviewUrl,
        state: 'changes_requested',
        action: event.action || null,
        reason: null,
      }, { client });

      const finished = await this._finishOn(client, row.id, 'applied', {
        ticketId,
        reviewNumber,
        eventAt,
      });
      await client.query('COMMIT');
      return this._response(finished, providerId, false, row.event, row.action, {
        state: 'changes_requested',
        fixRequestId: result?.request?.id ?? null,
        fixRequestCreated: Boolean(result?.created),
      });
    } catch {
      try {
        await client.query('ROLLBACK');
      } catch {
        // The connection is already unusable; the received row is retryable
        // after GIT_WEBHOOK_RECEIVED_STALE_SECONDS.
      }
      try {
        await this._finish(row.id, 'failed', {
          errorCode: 'processing_error',
          eventAt,
          reviewNumber,
        });
      } catch {
        // Keep the received row for stale recovery.
      }
      throw failed('Webhook delivery could not be applied');
    } finally {
      if (client) client.release();
    }
  }

  async _resolveHandoff(ticketId, ticket, event, eventAt, runner = pool) {
    const branch = firstText(event.headBranch, ticket.branch_name, ticket.fix_branch);
    const eventSha = firstText(event.reviewedSha);
    const headSha = firstText(event.headSha);
    if (eventSha && !SHA_RE.test(eventSha)) return { reason: 'missing_review_head' };

    // A review must be on the current PR head. A review of an older commit is
    // already superseded; it is not a new round to fix.
    if (eventSha && headSha && eventSha.toLowerCase() !== headSha.toLowerCase()) {
      return { reason: 'review_base_moved' };
    }

    let latest;
    try {
      latest = await runner.query(
        `SELECT reviewed_sha, round, completed_at
           FROM ticket_review_attempts
          WHERE ticket_id = $1 AND status = 'completed'
          ORDER BY completed_at DESC NULLS LAST, created_at DESC
          LIMIT 1`,
        [ticketId]
      );
    } catch {
      throw failed('Webhook review lookup failed');
    }
    const latestRow = latest.rows[0] || null;
    const latestSha = latestRow ? firstText(latestRow.reviewed_sha) : null;
    const latestCompletedAt = latestRow && latestRow.completed_at
      ? new Date(latestRow.completed_at).getTime()
      : null;

    let round = roundValue(ticket.review_round);
    let reviewedSha = eventSha;

    if (eventSha) {
      // Prefer the completed attempt that matches this review so a new round
      // uses its own round, not the previous attempt's.
      try {
        const matching = await runner.query(
          `SELECT reviewed_sha, round, completed_at
             FROM ticket_review_attempts
            WHERE ticket_id = $1 AND status = 'completed' AND reviewed_sha = $2
            LIMIT 1`,
          [ticketId, eventSha.toLowerCase()]
        );
        if (matching.rows[0]) round = roundValue(matching.rows[0].round);
      } catch {
        throw failed('Webhook review lookup failed');
      }

      // A different completed attempt newer than this event means the webhook
      // is stale. An attempt on the same SHA is the current review even when
      // its completed_at is slightly after the provider event time.
      const latestIsCurrent = latestSha
        && latestSha.toLowerCase() === eventSha.toLowerCase();
      if (!latestIsCurrent && latestCompletedAt != null && eventAt
          && eventAt.getTime() < latestCompletedAt) {
        return { reason: 'review_base_moved' };
      }
    } else {
      // The provider omitted the reviewed SHA: use the latest attempt/ticket
      // cache, as the original handoff did.
      reviewedSha = latestSha || firstText(ticket.reviewed_sha);
      if (latestRow) round = roundValue(latestRow.round);
      if (latestCompletedAt != null && eventAt
          && eventAt.getTime() < latestCompletedAt) {
        return { reason: 'review_base_moved' };
      }
    }

    if (!branch || branch.length > 255) return { reason: 'missing_review_head' };
    if (!reviewedSha || !SHA_RE.test(reviewedSha)) {
      return { reason: 'missing_review_head' };
    }
    return {
      branchResolution: {
        branch,
        reviewedSha: reviewedSha.toLowerCase(),
        round,
      },
    };
  }

  async _ignoreHandoffInTransaction(client, {
    repo, row, ticket, event, eventAt, providerId, reason,
  }) {
    await NotificationService.createForGitEvent({
      projectId: repo.project_id,
      ticketId: ticket.id,
      provider: providerId,
      reviewUrl: event.url || ticket.pr_url || null,
      state: 'changes_requested',
      action: 'ignored',
      reason,
    }, { client });

    const finished = await this._finishOn(client, row.id, 'ignored', {
      errorCode: reason,
      ticketId: ticket.id,
      reviewNumber: event.number ?? null,
      eventAt,
    });
    await client.query('COMMIT');
    return this._response(finished, providerId, false, row.event, row.action);
  }

  async _finish(deliveryId, outcome, options = {}) {
    try {
      return await this._finishOn(pool, deliveryId, outcome, options);
    } catch (error) {
      if (error && error.code === 'WEBHOOK_FAILED') throw error;
      throw failed('Webhook delivery could not be updated');
    }
  }

  async _finishOn(runner, deliveryId, outcome, {
    errorCode = null, ticketId = null, reviewNumber = null, eventAt = null,
  } = {}) {
    const result = await runner.query(
      `UPDATE git_webhook_deliveries
          SET outcome = $2, error_code = $3,
              ticket_id = COALESCE($4, ticket_id),
              review_number = COALESCE($5, review_number),
              event_at = COALESCE($6, event_at),
              processed_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [deliveryId, outcome, errorCode, ticketId, reviewNumber, eventAt]
    );
    if (!result.rows[0]) throw failed('Webhook delivery could not be updated');
    return result.rows[0];
  }

  _response(row, providerId, duplicate, event = row.event, action = row.action, extra = {}) {
    return {
      provider: providerId,
      event,
      action,
      outcome: row.outcome,
      duplicate,
      deliveryId: row.delivery_id,
      reviewNumber: row.review_number ?? null,
      ticketId: row.ticket_id ?? null,
      ...(row.error_code ? { reason: row.error_code } : {}),
      ...extra,
    };
  }
}

module.exports = new GitWebhookService();
module.exports.GitWebhookService = GitWebhookService;
module.exports.parseEnabled = parseEnabled;
module.exports.canonicalRepoIdentity = canonicalRepoIdentity;
module.exports.normalizeUrlKey = normalizeUrlKey;
module.exports.receivedStaleMs = receivedStaleMs;
