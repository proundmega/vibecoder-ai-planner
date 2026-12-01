const crypto = require('crypto');
const { pool } = require('../db');
const gitProviders = require('../providers/git');
const { decrypt } = require('../utils/crypto');
const { AppError } = require('../errors/HttpError');
const logger = require('../utils/logger');

const ENABLED = new Set(['true', '1', 'yes', 'on']);
const DISABLED = new Set(['false', '0', 'no', 'off']);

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

const PR_STATES = new Set(['open', 'draft', 'closed', 'merged']);

function normalizeRepository(value) {
  return String(value || '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
    .toLowerCase();
}

function normalizeReviewUrl(value) {
  if (!value) return null;
  const raw = String(value).trim();
  try {
    const parsed = new URL(raw);
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return raw.replace(/[?#].*$/, '').replace(/\/+$/, '');
  }
}

const unsupported = () => new AppError('Webhook provider is not supported', 401, 'WEBHOOK_UNSUPPORTED');
const unauthorized = () => new AppError('Webhook is not configured for this repository', 401, 'WEBHOOK_UNAUTHORIZED');

class GitWebhookService {
  async receive(projectId, providerParam, headers, rawBody) {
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
    if (!provider.verifyWebhook(headers, body, secret)) throw unauthorized();
    const fallback = sha256(body);
    let payload;
    try {
      payload = JSON.parse(body.toString('utf8'));
    } catch {
      const failed = await this._insert(repo, providerId, deliveryHeader(headers) || fallback, {
        event: eventHeader(headers) || 'unknown', action: null, eventAt: null, payloadSha256: fallback,
      });
      if (failed.duplicate && failed.row.outcome !== 'failed') {
        return this._response(failed.row, providerId, true);
      }
      await this._finish(failed.row.id, 'failed', 'invalid_json');
      throw new AppError('Invalid webhook payload', 400, 'INVALID_JSON');
    }
    const normalized = provider.normalizeWebhookEvent(headers, payload);
    const event = normalized?.event || eventHeader(headers) || 'unknown';
    const action = normalized?.action || payloadAction(payload);
    const inserted = await this._insert(repo, providerId,
      normalized?.deliveryId || deliveryHeader(headers) || fallback, {
        event,
        action,
        eventAt: normalized?.eventAt || null,
        reviewNumber: normalized?.number ?? null,
        payloadSha256: fallback,
      });
    if (inserted.duplicate && inserted.row.outcome !== 'failed') {
      return this._response(inserted.row, providerId, true);
    }
    if (!normalized) {
      return this._ignore(inserted.row, providerId, event, action, 'unsupported_event');
    }
    if (!this._repositoryMatches(provider, repo, normalized.repository)) {
      return this._ignore(inserted.row, providerId, event, action,
        'repository_mismatch', normalized);
    }
    const ticket = await this._matchTicket(projectId, normalized);
    if (!ticket) {
      return this._ignore(inserted.row, providerId, event, action,
        'ticket_not_found', normalized);
    }
    if (ticket.ambiguous) {
      return this._ignore(inserted.row, providerId, event, action,
        'ambiguous_ticket', normalized);
    }
    if (normalized.state === 'review') {
      const reason = normalized.reviewDecision === 'changes_requested'
        ? 'handoff_pending' : 'review_no_action';
      return this._ignore(inserted.row, providerId, event, action, reason,
        normalized, ticket.id);
    }
    if (!PR_STATES.has(normalized.state)) {
      return this._ignore(inserted.row, providerId, event, action,
        'unsupported_event', normalized, ticket.id);
    }
    const last = await this._lastApplied(repo.id, ticket.id, inserted.row.id);
    if (last && this._isOlder(normalized.eventAt || inserted.row.received_at, last)) {
      return this._ignore(inserted.row, providerId, event, action,
        'stale_event', normalized, ticket.id);
    }
    const applied = await this._applyState(ticket.id, projectId, normalized.state);
    if (!applied) {
      return this._ignore(inserted.row, providerId, event, action,
        'ticket_not_found', normalized, ticket.id);
    }
    const finished = await this._finish(inserted.row.id, 'applied', null,
      ticket.id, normalized.number);
    logger.info('Git webhook applied', {
      provider: providerId, event, action, outcome: 'applied',
      deliveryId: inserted.row.delivery_id,
    });
    return this._response(finished, providerId, false, event, action);
  }

  async _resolveRepo(projectId, providerId) {
    const result = await pool.query(
      `SELECT id, project_id, provider, repo_url, provider_base_url, auth_mode,
              webhook_secret_encrypted FROM project_repos
        WHERE project_id = $1 AND provider = $2 AND is_active = TRUE
        ORDER BY created_at DESC LIMIT 1`,
      [projectId, providerId]
    );
    return result.rows[0] || null;
  }

  _repositoryMatches(provider, repo, repository) {
    if (!repository) return false;
    let parsed;
    try {
      parsed = provider.parseRepoUrl(repo.repo_url);
    } catch {
      return false;
    }
    return normalizeRepository(repository)
      === normalizeRepository(`${parsed.owner}/${parsed.repo}`);
  }

  async _matchTicket(projectId, event) {
    if (event.url) {
      const byUrl = await pool.query(
        `SELECT id, status, phase, pr_url, branch_name, reviewed_sha, review_round
           FROM tickets WHERE project_id = $1 AND deleted_at IS NULL AND pr_url IS NOT NULL`,
        [projectId]
      );
      const wanted = normalizeReviewUrl(event.url);
      const matches = byUrl.rows.filter(row => normalizeReviewUrl(row.pr_url) === wanted);
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) return { ambiguous: true };
    }
    if (event.headBranch) {
      const byBranch = await pool.query(
        `SELECT id, status, phase, pr_url, branch_name, reviewed_sha, review_round
           FROM tickets WHERE project_id = $1 AND deleted_at IS NULL AND branch_name = $2`,
        [projectId, event.headBranch]
      );
      if (byBranch.rows.length === 1) return byBranch.rows[0];
      if (byBranch.rows.length > 1) return { ambiguous: true };
    }
    return null;
  }

  async _lastApplied(repoId, ticketId, deliveryId) {
    const result = await pool.query(
      `SELECT event_at, received_at FROM git_webhook_deliveries
        WHERE repo_id = $1 AND ticket_id = $2 AND outcome = 'applied' AND id <> $3
        ORDER BY COALESCE(event_at, received_at) DESC, id DESC LIMIT 1`,
      [repoId, ticketId, deliveryId]
    );
    return result.rows[0] || null;
  }

  _isOlder(current, last) {
    const currentTime = new Date(current).getTime();
    const lastTime = new Date(last.event_at || last.received_at).getTime();
    return Number.isFinite(currentTime) && Number.isFinite(lastTime)
      && currentTime < lastTime;
  }

  async _applyState(ticketId, projectId, state) {
    const result = await pool.query(
      `UPDATE tickets SET pr_state = $1, updated_at = NOW()
        WHERE id = $2 AND project_id = $3 AND deleted_at IS NULL RETURNING id`,
      [state, ticketId, projectId]
    );
    return result.rows[0] || null;
  }

  async _ignore(delivery, providerId, event, action, reason, normalized = null, ticketId = null) {
    const finished = await this._finish(delivery.id, 'ignored', reason, ticketId,
      normalized?.number ?? null);
    logger.info('Git webhook ignored', {
      provider: providerId, event, action, outcome: 'ignored', reason,
      deliveryId: delivery.delivery_id,
    });
    return this._response(finished, providerId, false, event, action);
  }

  async _insert(repo, providerId, deliveryId, {
    event, action, eventAt, reviewNumber = null, payloadSha256,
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
      throw new AppError('Webhook delivery could not be recorded', 500, 'WEBHOOK_FAILED');
    }
    if (inserted.rows[0]) return { row: inserted.rows[0], duplicate: false };
    let existing;
    try {
      existing = await pool.query(
        'SELECT * FROM git_webhook_deliveries WHERE repo_id = $1 AND delivery_id = $2',
        [repo.id, deliveryId]
      );
    } catch {
      throw new AppError('Webhook delivery could not be read', 500, 'WEBHOOK_FAILED');
    }
    if (!existing.rows[0]) {
      throw new AppError('Webhook delivery could not be recorded', 500, 'WEBHOOK_FAILED');
    }
    return { row: existing.rows[0], duplicate: true };
  }

  async _finish(deliveryId, outcome, errorCode, ticketId = null, reviewNumber = null) {
    let result;
    try {
      result = await pool.query(
        `UPDATE git_webhook_deliveries SET outcome = $2, error_code = $3,
                ticket_id = COALESCE($4, ticket_id),
                review_number = COALESCE($5, review_number),
                processed_at = NOW() WHERE id = $1 RETURNING *`,
        [deliveryId, outcome, errorCode, ticketId, reviewNumber]
      );
    } catch {
      throw new AppError('Webhook delivery could not be updated', 500, 'WEBHOOK_FAILED');
    }
    if (!result.rows[0]) throw new AppError('Webhook delivery could not be updated', 500, 'WEBHOOK_FAILED');
    return result.rows[0];
  }

  _response(row, providerId, duplicate, event = row.event, action = row.action) {
    return {
      provider: providerId,
      event,
      action,
      outcome: row.outcome,
      duplicate,
      deliveryId: row.delivery_id,
      ticketId: row.ticket_id || null,
      reviewNumber: row.review_number ?? null,
      ...(row.error_code ? { reason: row.error_code } : {}),
    };
  }
}

module.exports = new GitWebhookService();
module.exports.GitWebhookService = GitWebhookService;
module.exports.parseEnabled = parseEnabled;
