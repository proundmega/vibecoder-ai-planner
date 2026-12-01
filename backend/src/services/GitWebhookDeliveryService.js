const crypto = require('crypto');
const { pool } = require('../db');
const gitProviders = require('../providers/git');
const { decrypt } = require('../utils/crypto');
const logger = require('../utils/logger');
const {
  NotFoundError,
  ValidationError,
  UnauthorizedError,
} = require('../errors/HttpError');

/**
 * fg-63 phase B2: signed, idempotent webhook receiver.
 *
 * The receiver makes no provider calls and trusts only the verified raw body.
 * It resolves the exact (project, provider) repository, verifies the provider
 * signature, records one delivery row per id, binds the payload repository to
 * the connected URL, matches the ticket by PR URL (then branch), and applies
 * only `tickets.pr_state`. The changes-requested fix handoff and notifications
 * are phase C; those events are recorded as ignored for now.
 */

const MAX_EVENT_LENGTH = 120;

function truthy(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  return !/^(false|0|no|off)$/i.test(String(value).trim());
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function shortHeader(value) {
  if (Array.isArray(value)) return value[0] || null;
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function eventHeader(headers) {
  return shortHeader(
    gitProviders.webhookHeader(headers, 'x-github-event')
    || gitProviders.webhookHeader(headers, 'x-forgejo-event')
    || gitProviders.webhookHeader(headers, 'x-gitea-event')
    || gitProviders.webhookHeader(headers, 'x-gitlab-event')
  ) || 'unknown';
}

function deliveryHeader(headers) {
  return shortHeader(
    gitProviders.webhookHeader(headers, 'x-github-delivery')
    || gitProviders.webhookHeader(headers, 'x-forgejo-delivery')
    || gitProviders.webhookHeader(headers, 'x-gitea-delivery')
    || gitProviders.webhookHeader(headers, 'x-gitlab-event-uuid')
  );
}

function canonicalRepoIdentity(repoUrl) {
  const raw = String(repoUrl || '').trim();
  if (!raw) return null;
  let pathname = null;
  if (/^git@[^:]+:/i.test(raw)) {
    pathname = raw.slice(raw.indexOf(':') + 1);
  } else if (/^ssh:\/\//i.test(raw)) {
    try {
      pathname = new URL(raw).pathname;
    } catch {
      return null;
    }
  } else {
    try {
      pathname = new URL(raw).pathname;
    } catch {
      return null;
    }
  }
  if (!pathname) return null;
  const identity = pathname
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
    .toLowerCase();
  return identity || null;
}

function reviewKey(value) {
  try {
    const url = new URL(String(value));
    return `${url.host.toLowerCase()}${url.pathname.replace(/\/+$/g, '').toLowerCase()}`;
  } catch {
    return null;
  }
}

function eventTime(value) {
  if (!value) return new Date();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

class GitWebhookDeliveryService {
  constructor({
    pool: db = pool,
    providers = gitProviders,
    config = process.env,
    log = logger,
  } = {}) {
    this.pool = db;
    this.providers = providers;
    this.config = config;
    this.log = log;
  }

  enabled() {
    return truthy(
      this.config.GIT_WEBHOOKS_ENABLED,
      this.config.NODE_ENV !== 'production'
    );
  }

  unsupported(message = 'Webhooks are not supported for this provider') {
    const error = new UnauthorizedError(message);
    error.code = 'WEBHOOK_UNSUPPORTED';
    return error;
  }

  async repoRow(projectId, providerId) {
    const result = await this.pool.query(
      `SELECT id, project_id, provider, repo_url, provider_project_id,
              webhook_secret_encrypted, is_active
         FROM project_repos
        WHERE project_id = $1 AND provider = $2 AND is_active = TRUE
        ORDER BY created_at DESC
        LIMIT 1`,
      [projectId, providerId]
    );
    return result.rows[0] || null;
  }

  async insertDelivery({
    repo,
    provider,
    deliveryId,
    event,
    action = null,
    outcome,
    eventAt,
    payloadSha256,
    errorCode = null,
    ticketId = null,
    reviewNumber = null,
  }) {
    const inserted = await this.pool.query(
      `INSERT INTO git_webhook_deliveries
         (repo_id, project_id, provider, delivery_id, event, action, outcome,
          ticket_id, review_number, event_at, payload_sha256, error_code,
          processed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
               CASE WHEN $7 = 'received' THEN NULL ELSE NOW() END)
       ON CONFLICT (repo_id, delivery_id) DO NOTHING
       RETURNING *`,
      [
        repo.id,
        repo.project_id,
        provider,
        deliveryId,
        String(event || 'unknown').slice(0, MAX_EVENT_LENGTH),
        action,
        outcome,
        ticketId,
        reviewNumber,
        eventAt,
        payloadSha256,
        errorCode,
      ]
    );
    return inserted.rows[0] || null;
  }

  async existingDelivery(repoId, deliveryId) {
    const result = await this.pool.query(
      `SELECT * FROM git_webhook_deliveries
        WHERE repo_id = $1 AND delivery_id = $2
        LIMIT 1`,
      [repoId, deliveryId]
    );
    return result.rows[0] || null;
  }

  async finishDelivery(id, {
    outcome,
    ticketId = null,
    reviewNumber = null,
    eventAt = null,
    errorCode = null,
  }) {
    await this.pool.query(
      `UPDATE git_webhook_deliveries
          SET outcome = $2,
              ticket_id = $3,
              review_number = $4,
              event_at = COALESCE($5, event_at),
              error_code = $6,
              processed_at = NOW()
        WHERE id = $1`,
      [id, outcome, ticketId, reviewNumber, eventAt, errorCode]
    );
  }

  async findTicket(projectId, event) {
    if (event.url) {
      const key = reviewKey(event.url);
      const rows = await this.pool.query(
        `SELECT id, status, phase, pr_state, pr_url, branch_name
           FROM tickets
          WHERE project_id = $1 AND deleted_at IS NULL AND pr_url IS NOT NULL`,
        [projectId]
      );
      const matches = rows.rows.filter(ticket => reviewKey(ticket.pr_url) === key);
      if (matches.length === 1) return { ticket: matches[0] };
      if (matches.length > 1) return { ambiguous: true };
    }
    if (event.headBranch) {
      const rows = await this.pool.query(
        `SELECT id, status, phase, pr_state, pr_url, branch_name
           FROM tickets
          WHERE project_id = $1 AND deleted_at IS NULL AND branch_name = $2`,
        [projectId, event.headBranch]
      );
      if (rows.rows.length === 1) return { ticket: rows.rows[0] };
      if (rows.rows.length > 1) return { ambiguous: true };
    }
    return {};
  }

  async receive({
    projectId,
    provider,
    headers,
    rawBody,
  }) {
    if (!this.enabled()) {
      throw new NotFoundError('Webhooks are disabled');
    }
    if (!Buffer.isBuffer(rawBody)) {
      throw new ValidationError('A raw webhook body is required');
    }

    let providerId;
    try {
      providerId = this.providers.normalizeProviderId(provider);
    } catch {
      throw this.unsupported();
    }
    const capabilities = this.providers.getCapabilities(providerId);
    if (!capabilities.supportsWebhooks) throw this.unsupported();

    const repo = await this.repoRow(projectId, providerId);
    if (!repo) throw new NotFoundError('Webhook repository is not connected');
    if (!repo.webhook_secret_encrypted) {
      const error = new UnauthorizedError('Webhook secret is not configured');
      error.code = 'WEBHOOK_SECRET_MISSING';
      throw error;
    }

    let secret;
    try {
      secret = decrypt(repo.webhook_secret_encrypted);
    } catch {
      const error = new UnauthorizedError('Webhook secret cannot be read');
      error.code = 'WEBHOOK_SECRET_MISSING';
      throw error;
    }

    const providerInstance = this.providers.registry.get(providerId, {
      credential: null,
    });
    if (!this.providers.supportsWebhookIngestion(providerInstance)) {
      throw this.unsupported();
    }
    if (!providerInstance.verifyWebhook(headers, rawBody, secret)) {
      const error = new UnauthorizedError('Invalid webhook signature');
      error.code = 'INVALID_SIGNATURE';
      throw error;
    }

    const payloadSha256 = sha256(rawBody);
    const rawEvent = eventHeader(headers);
    const rawDeliveryId = deliveryHeader(headers) || payloadSha256;

    let payload;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      const row = await this.insertDelivery({
        repo,
        provider: providerId,
        deliveryId: rawDeliveryId,
        event: rawEvent,
        outcome: 'failed',
        eventAt: new Date(),
        payloadSha256,
        errorCode: 'invalid_json',
      });
      return row
        ? { httpStatus: 400, outcome: 'failed', errorCode: 'invalid_json' }
        : { httpStatus: 200, outcome: 'duplicate' };
    }

    const event = providerInstance.normalizeWebhookEvent(headers, payload);
    if (!event) {
      const row = await this.insertDelivery({
        repo,
        provider: providerId,
        deliveryId: rawDeliveryId,
        event: rawEvent,
        outcome: 'ignored',
        eventAt: new Date(),
        payloadSha256,
        errorCode: 'unsupported_event',
      });
      return row
        ? { httpStatus: 200, outcome: 'ignored', errorCode: 'unsupported_event' }
        : { httpStatus: 200, outcome: 'duplicate' };
    }

    const deliveryId = event.deliveryId || rawDeliveryId;
    const eventAt = eventTime(event.eventAt);
    const row = await this.insertDelivery({
      repo,
      provider: providerId,
      deliveryId,
      event: event.event || rawEvent,
      action: event.action || null,
      outcome: 'received',
      eventAt,
      payloadSha256,
    });
    if (!row) {
      const existing = await this.existingDelivery(repo.id, deliveryId);
      return {
        httpStatus: 200,
        outcome: 'duplicate',
        delivery: existing,
      };
    }

    try {
      const expected = canonicalRepoIdentity(repo.repo_url);
      const actual = String(event.repository || '')
        .replace(/^\/+|\/+$/g, '')
        .replace(/\.git$/i, '')
        .toLowerCase();
      if (!expected || !actual || expected !== actual) {
        await this.finishDelivery(row.id, {
          outcome: 'ignored',
          errorCode: 'repository_mismatch',
          eventAt,
          reviewNumber: event.number || null,
        });
        return {
          httpStatus: 200,
          outcome: 'ignored',
          errorCode: 'repository_mismatch',
        };
      }

      const match = await this.findTicket(projectId, event);
      if (!match.ticket) {
        await this.finishDelivery(row.id, {
          outcome: 'ignored',
          errorCode: match.ambiguous ? 'ticket_ambiguous' : 'ticket_not_found',
          eventAt,
          reviewNumber: event.number || null,
        });
        return {
          httpStatus: 200,
          outcome: 'ignored',
          errorCode: match.ambiguous ? 'ticket_ambiguous' : 'ticket_not_found',
        };
      }
      const ticket = match.ticket;

      // Review events are audit-only in B2; phase C adds the changes-requested
      // handoff and notifications.
      if (event.state === 'review') {
        const errorCode = event.reviewDecision === 'changes_requested'
          ? 'fix_handoff_pending'
          : 'review_audit_only';
        await this.finishDelivery(row.id, {
          outcome: 'ignored',
          ticketId: ticket.id,
          reviewNumber: event.number || null,
          eventAt,
          errorCode,
        });
        return {
          httpStatus: 200,
          outcome: 'ignored',
          errorCode,
          ticketId: ticket.id,
        };
      }

      if (!['open', 'draft', 'merged', 'closed'].includes(event.state)) {
        await this.finishDelivery(row.id, {
          outcome: 'ignored',
          ticketId: ticket.id,
          reviewNumber: event.number || null,
          eventAt,
          errorCode: 'unsupported_event',
        });
        return {
          httpStatus: 200,
          outcome: 'ignored',
          errorCode: 'unsupported_event',
          ticketId: ticket.id,
        };
      }

      const last = await this.pool.query(
        `SELECT event_at, received_at
           FROM git_webhook_deliveries
          WHERE repo_id = $1 AND ticket_id = $2
            AND outcome = 'applied' AND id <> $3
          ORDER BY COALESCE(event_at, received_at) DESC, id DESC
          LIMIT 1`,
        [repo.id, ticket.id, row.id]
      );
      if (last.rows[0]) {
        const previous = new Date(
          last.rows[0].event_at || last.rows[0].received_at
        ).getTime();
        if (eventAt.getTime() < previous) {
          await this.finishDelivery(row.id, {
            outcome: 'ignored',
            ticketId: ticket.id,
            reviewNumber: event.number || null,
            eventAt,
            errorCode: 'stale_event',
          });
          return {
            httpStatus: 200,
            outcome: 'ignored',
            errorCode: 'stale_event',
            ticketId: ticket.id,
          };
        }
      }

      await this.pool.query(
        `UPDATE tickets
            SET pr_state = $1, updated_at = NOW()
          WHERE id = $2 AND project_id = $3`,
        [event.state, ticket.id, projectId]
      );
      await this.finishDelivery(row.id, {
        outcome: 'applied',
        ticketId: ticket.id,
        reviewNumber: event.number || null,
        eventAt,
      });
      return {
        httpStatus: 200,
        outcome: 'applied',
        ticketId: ticket.id,
        reviewNumber: event.number || null,
        state: event.state,
      };
    } catch (error) {
      await this.finishDelivery(row.id, {
        outcome: 'failed',
        eventAt,
        errorCode: 'processing_error',
        ticketId: null,
        reviewNumber: event.number || null,
      }).catch(() => {});
      throw error;
    }
  }
}

const instance = new GitWebhookDeliveryService();
module.exports = instance;
module.exports.GitWebhookDeliveryService = GitWebhookDeliveryService;
module.exports.canonicalRepoIdentity = canonicalRepoIdentity;
module.exports.reviewKey = reviewKey;
